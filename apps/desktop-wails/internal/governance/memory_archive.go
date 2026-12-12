package governance

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func (s *Service) exportMemoryLinks(ctx context.Context) (domain.MemoryLinkArchive, error) {
	var archive domain.MemoryLinkArchive
	db := s.st.DB()
	var raw []byte
	if err := db.QueryRowContext(ctx, `SELECT json_group_array(json_object(
		'memoryId', memory_id, 'entityId', entity_id, 'role', role, 'createdAt', l.created_at) ORDER BY l.rowid)
		FROM memory_entity_links l JOIN bot_memories m ON m.id = l.memory_id WHERE m.status = 'active'`).Scan(&raw); err != nil {
		return archive, err
	}
	if err := json.Unmarshal(raw, &archive.MemoryEntityLinks); err != nil || len(archive.MemoryEntityLinks) == 0 {
		return archive, err
	}
	if found, err := store.HasOntologyEntities(ctx, db); err != nil || !found {
		return archive, err
	}
	if err := db.QueryRowContext(ctx, `SELECT json_group_array(json_object(
		'id', e.id, 'ownerId', e.owner_id, 'kind', e.kind, 'refType', e.ref_type, 'refId', e.ref_id,
		'name', e.name, 'summary', e.summary, 'tags', json(e.tags), 'metadata', json(e.metadata),
		'origin', e.origin, 'status', e.status, 'createdAt', e.created_at, 'updatedAt', e.updated_at))
		FROM ontology_entities e WHERE EXISTS (
			SELECT 1 FROM memory_entity_links l JOIN bot_memories m ON l.memory_id = m.id
			WHERE l.entity_id = e.id AND m.owner_id = e.owner_id AND m.status = 'active')`).Scan(&raw); err != nil {
		return archive, err
	}
	err := json.Unmarshal(raw, &archive.MemoryEntities)
	return archive, err
}

// Reuse an existing project/bot by reference even if the receiving installation assigned a different ID.
func restoreMemoryEntity(ctx context.Context, tx *sql.Tx, id, owner string, entity domain.MemoryEntitySnapshot) (string, error) {
	var mapped, foundOwner string
	err := tx.QueryRowContext(ctx, `SELECT id, owner_id FROM ontology_entities
		WHERE id = ? OR (ref_type = ? AND ref_id = ?) ORDER BY id = ? DESC LIMIT 1`,
		id, entity.RefType, entity.RefID, id).Scan(&mapped, &foundOwner)
	if err == nil {
		if foundOwner != owner {
			return "", domain.NewValidationError("memory entity belongs to a different owner")
		}
		return mapped, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if entity.ID == "" {
		return "", nil
	}
	if entity.OwnerID != owner || (entity.Status != "active" && entity.Status != "archived") {
		return "", domain.NewValidationError("invalid archived memory entity")
	}
	tags, err := json.Marshal(entity.Tags)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ontology_entities
		(id, owner_id, kind, ref_type, ref_id, name, summary, tags, metadata, origin, status, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, owner, entity.Kind, entity.RefType, entity.RefID, entity.Name, entity.Summary, string(tags),
		string(entity.Metadata), entity.Origin, entity.Status, entity.CreatedAt, entity.UpdatedAt)
	return id, err
}

func restoreMemoriesTx(ctx context.Context, tx *sql.Tx, memories []domain.BotMemoryEntry, archive domain.MemoryLinkArchive, warnings *[]string) ([]domain.BotMemoryEntry, error) {
	hasOntology, err := store.HasOntologyEntities(ctx, tx)
	if err != nil {
		return nil, err
	}
	entities := make(map[string]domain.MemoryEntitySnapshot, len(archive.MemoryEntities))
	for _, e := range archive.MemoryEntities {
		entities[e.ID] = e
	}
	type key struct{ memory, entity string }
	links := make(map[key]domain.MemoryEntityLink, len(archive.MemoryEntityLinks))
	for _, link := range archive.MemoryEntityLinks {
		links[key{link.MemoryID, link.EntityID}] = link
	}
	restored := make([]domain.BotMemoryEntry, 0, len(memories))
	for _, m := range memories {
		if execution.ContainsPlaintextSecret(m.Content + "\n" + m.ContentRef + "\n" + m.SourceRef) {
			*warnings = append(*warnings, fmt.Sprintf("Skipped memory %s: plaintext secret detected", m.ID))
			continue
		}
		if m.LinkedEntityIDs != nil && (m.Status == "" || m.Status == "active") {
			requested := m.LinkedEntityIDs
			m.LinkedEntityIDs = make([]string, 0, len(requested))
			for _, id := range requested {
				mapped := id
				if hasOntology {
					mapped, err = restoreMemoryEntity(ctx, tx, id, nonEmptyStr(m.OwnerID, "local"), entities[id])
					if err != nil {
						return nil, err
					}
					if mapped == "" {
						*warnings = append(*warnings, fmt.Sprintf("Skipped missing entity %s for memory %s", id, m.ID))
						continue
					}
				}
				m.LinkedEntityIDs = append(m.LinkedEntityIDs, mapped)
				if link, ok := links[key{m.ID, id}]; ok {
					if _, err := tx.ExecContext(ctx, `INSERT INTO memory_entity_links (memory_id, entity_id, role, created_at)
						VALUES (?, ?, ?, ?) ON CONFLICT(memory_id, entity_id) DO UPDATE SET role = excluded.role, created_at = excluded.created_at`,
						m.ID, mapped, link.Role, link.CreatedAt); err != nil {
						return nil, err
					}
				}
			}
		}
		if err := upsertBotMemoryTx(ctx, tx, &m); err != nil {
			return nil, err
		}
		restored = append(restored, m)
	}
	return restored, nil
}
