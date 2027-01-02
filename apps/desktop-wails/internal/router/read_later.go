package router

import (
	"context"
	"encoding/json"
	"sort"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

type readingRow struct {
	Revision int64                  `json:"revision"`
	Change   domain.ReadLaterChange `json:"change"`
}
type readingState struct {
	Revision int64        `json:"revision"`
	Entries  []readingRow `json:"entries"`
}

func (s *Service) SyncReadLater(ctx context.Context, input domain.ReadLaterSyncInput) (domain.ReadLaterSyncResult, error) {
	const key = "botvis:reading:v1"
	var result domain.ReadLaterSyncResult
	if input.Since < 0 || input.Changes == nil || len(input.Changes) > 1024 {
		return result, domain.NewValidationError("Invalid reading sync request")
	}
	s.readingMu.Lock()
	defer s.readingMu.Unlock()
	raw, found, err := s.st.GetMeta(ctx, key)
	if err != nil {
		return result, err
	}
	var state readingState
	if found {
		if err = json.Unmarshal([]byte(raw), &state); err != nil {
			return result, err
		}
	}
	result.Changes = []domain.ReadLaterChange{}
	result.Revision = state.Revision
	if input.Since > state.Revision {
		input.Since = 0
	}
	if len(input.Changes) > 0 {
		rows := make(map[string]readingRow)
		for _, row := range state.Entries {
			rows[row.Change.Kind+":"+row.Change.ThreadID] = row
		}
		dirty := false
		for _, change := range input.Changes {
			data, err := json.Marshal(change.Value)
			if err != nil || len(data) > 32768 || (change.Kind != "bookmark" && change.Kind != "view") || change.ThreadID == "" || len(change.ThreadID) > 1024 || change.At <= 0 || change.At > 8640000000000000 || (change.Value == nil && change.Kind != "bookmark") {
				return result, domain.NewValidationError("Invalid reading change")
			}
			id := change.Kind + ":" + change.ThreadID
			prev := rows[id].Change
			if prev.At > change.At || (prev.At == change.At && (prev.Value == nil || change.Value != nil)) {
				continue
			}
			rows[id] = readingRow{state.Revision + 1, change}
			dirty = true
		}
		if dirty {
			state.Revision++
			state.Entries = nil
			for _, row := range rows {
				state.Entries = append(state.Entries, row)
			}
			sort.Slice(state.Entries, func(i, j int) bool {
				a, b := state.Entries[i].Change, state.Entries[j].Change
				if a.At == b.At {
					return a.ThreadID < b.ThreadID
				}
				return a.At > b.At
			})
			limits := map[string]int{"bookmark": 200, "view": 120, "removed": 512}
			kept := state.Entries[:0]
			for _, row := range state.Entries {
				group := row.Change.Kind
				if row.Change.Value == nil {
					group = "removed"
				}
				if limits[group] > 0 {
					kept = append(kept, row)
					limits[group]--
				}
			}
			state.Entries = kept
			encoded, err := json.Marshal(state)
			if err != nil {
				return result, err
			}
			if err = s.st.SetMeta(ctx, key, string(encoded)); err != nil {
				return result, err
			}
			result.Revision = state.Revision
			if ev, e := s.st.Events().Append(ctx, "bot", "reading", "bot.reading_updated", map[string]any{"revision": state.Revision}); e == nil {
				s.st.Events().Publish(ev)
			}
		}
	}
	for _, row := range state.Entries {
		if row.Revision > input.Since {
			result.Changes = append(result.Changes, row.Change)
		}
	}
	return result, nil
}
