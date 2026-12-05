package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const defaultSubscriberBuffer = 128

// EventBus provides thread-safe in-memory pub/sub distribution for DomainEvents.
type EventBus struct {
	mu          sync.RWMutex
	nextID      uint64
	subscribers map[uint64]chan domain.DomainEvent
}

// NewEventBus constructs an empty EventBus.
func NewEventBus() *EventBus {
	return &EventBus{
		subscribers: make(map[uint64]chan domain.DomainEvent),
	}
}

// Subscribe registers a listener channel and returns an idempotent unsubscribe function.
// Slow subscribers drop overflow events rather than blocking publishers.
func (b *EventBus) Subscribe(bufferSize ...int) (<-chan domain.DomainEvent, func()) {
	buf := defaultSubscriberBuffer
	if len(bufferSize) > 0 && bufferSize[0] > 0 {
		buf = bufferSize[0]
	}
	ch := make(chan domain.DomainEvent, buf)

	b.mu.Lock()
	b.nextID++
	id := b.nextID
	b.subscribers[id] = ch
	b.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if sub, ok := b.subscribers[id]; ok {
				delete(b.subscribers, id)
				close(sub)
			}
			b.mu.Unlock()
		})
	}
	return ch, unsub
}

// Publish broadcasts an event to all current subscribers without blocking.
func (b *EventBus) Publish(event domain.DomainEvent) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	for _, ch := range b.subscribers {
		select {
		case ch <- event:
		default:
			// Drop for lagging subscriber so control-plane writes never stall.
		}
	}
}

// SubscriberCount returns the number of active subscribers.
func (b *EventBus) SubscriberCount() int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.subscribers)
}

// EventStore persists append-only DomainEvents in SQLite and notifies an optional EventBus.
type EventStore struct {
	db  *sql.DB
	bus *EventBus
}

// NewEventStore constructs an EventStore backed by db and publishing to bus.
func NewEventStore(db *sql.DB, bus *EventBus) *EventStore {
	return &EventStore{db: db, bus: bus}
}

// Append writes a new DomainEvent atomically with per-aggregate sequence and global_seq,
// then publishes it to the attached EventBus after the transaction commits.
func (e *EventStore) Append(
	ctx context.Context,
	aggregateType string,
	aggregateID string,
	eventType string,
	payload map[string]any,
	occurredAt ...time.Time,
) (domain.DomainEvent, error) {
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.DomainEvent{}, err
	}
	ev, err := e.AppendTx(ctx, tx, aggregateType, aggregateID, eventType, payload, occurredAt...)
	if err != nil {
		_ = tx.Rollback()
		return domain.DomainEvent{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.DomainEvent{}, err
	}
	if e.bus != nil {
		e.bus.Publish(ev)
	}
	return ev, nil
}

// AppendTx appends a DomainEvent inside an existing SQL transaction. Callers using AppendTx
// should call store.Bus().Publish(ev) after their transaction commits.
func (e *EventStore) AppendTx(
	ctx context.Context,
	tx *sql.Tx,
	aggregateType string,
	aggregateID string,
	eventType string,
	payload map[string]any,
	occurredAt ...time.Time,
) (domain.DomainEvent, error) {
	if strings.TrimSpace(aggregateType) == "" || strings.TrimSpace(aggregateID) == "" || strings.TrimSpace(eventType) == "" {
		return domain.DomainEvent{}, domain.NewValidationError("aggregateType, aggregateID, and eventType are required")
	}

	ts := time.Now().UTC()
	if len(occurredAt) > 0 && !occurredAt[0].IsZero() {
		ts = occurredAt[0].UTC()
	}
	tsStr := ts.Format(time.RFC3339Nano)

	var maxSeq int64
	if err := tx.QueryRowContext(
		ctx,
		"SELECT COALESCE(MAX(sequence), 0) FROM domain_events WHERE aggregate_id = ?",
		aggregateID,
	).Scan(&maxSeq); err != nil {
		return domain.DomainEvent{}, fmt.Errorf("query next event sequence: %w", err)
	}
	seq := maxSeq + 1

	safePayload := payload
	if safePayload == nil {
		safePayload = map[string]any{}
	}
	rawPayload, err := json.Marshal(safePayload)
	if err != nil {
		return domain.DomainEvent{}, fmt.Errorf("marshal event payload: %w", err)
	}

	eventID := "evt_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
	res, err := tx.ExecContext(
		ctx,
		`INSERT INTO domain_events (id, aggregate_type, aggregate_id, sequence, type, payload, occurred_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		eventID,
		aggregateType,
		aggregateID,
		seq,
		eventType,
		string(rawPayload),
		tsStr,
	)
	if err != nil {
		return domain.DomainEvent{}, fmt.Errorf("insert domain event: %w", err)
	}
	globalSeq, err := res.LastInsertId()
	if err != nil {
		return domain.DomainEvent{}, fmt.Errorf("read global_seq: %w", err)
	}

	return domain.DomainEvent{
		ID:            eventID,
		GlobalSeq:     globalSeq,
		AggregateType: aggregateType,
		AggregateID:   aggregateID,
		Sequence:      seq,
		Type:          eventType,
		Payload:       safePayload,
		OccurredAt:    tsStr,
	}, nil
}

// Publish broadcasts an event on the EventBus (e.g. after AppendTx commits).
func (e *EventStore) Publish(event domain.DomainEvent) {
	if e.bus != nil {
		e.bus.Publish(event)
	}
}

// Subscribe delegates to the underlying EventBus.
func (e *EventStore) Subscribe(bufferSize ...int) (<-chan domain.DomainEvent, func()) {
	return e.bus.Subscribe(bufferSize...)
}

// ListAfter returns all events strictly after globalSeq ordered ascending by global_seq.
func (e *EventStore) ListAfter(ctx context.Context, globalSeq int64, limit ...int) ([]domain.DomainEvent, error) {
	lim := 0
	if len(limit) > 0 && limit[0] > 0 {
		lim = limit[0]
	}
	return e.List(ctx, domain.EventFilter{
		AfterGlobalSeq: &globalSeq,
		Limit:          lim,
	})
}

// List queries domain events with optional aggregateType, aggregateID, afterGlobalSeq, and limit filters.
func (e *EventStore) List(ctx context.Context, filter domain.EventFilter) ([]domain.DomainEvent, error) {
	var clauses []string
	var args []any

	if filter.AggregateType != "" {
		clauses = append(clauses, "aggregate_type = ?")
		args = append(args, filter.AggregateType)
	}
	if filter.AggregateID != "" {
		clauses = append(clauses, "aggregate_id = ?")
		args = append(args, filter.AggregateID)
	}
	if filter.AfterGlobalSeq != nil {
		clauses = append(clauses, "global_seq > ?")
		args = append(args, *filter.AfterGlobalSeq)
	}

	query := "SELECT global_seq, id, aggregate_type, aggregate_id, sequence, type, payload, occurred_at FROM domain_events"
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY global_seq ASC"
	if filter.Limit > 0 {
		query += " LIMIT ?"
		args = append(args, filter.Limit)
	}

	rows, err := e.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list domain events: %w", err)
	}
	defer rows.Close()

	events := []domain.DomainEvent{}
	for rows.Next() {
		var ev domain.DomainEvent
		var payloadRaw string
		if err := rows.Scan(
			&ev.GlobalSeq,
			&ev.ID,
			&ev.AggregateType,
			&ev.AggregateID,
			&ev.Sequence,
			&ev.Type,
			&payloadRaw,
			&ev.OccurredAt,
		); err != nil {
			return nil, fmt.Errorf("scan domain event: %w", err)
		}
		ev.Payload = map[string]any{}
		if payloadRaw != "" {
			_ = json.Unmarshal([]byte(payloadRaw), &ev.Payload)
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return events, nil
}

// LatestGlobalSeq returns the current highest global_seq in domain_events (0 if empty).
func (e *EventStore) LatestGlobalSeq(ctx context.Context) (int64, error) {
	var seq int64
	if err := e.db.QueryRowContext(ctx, "SELECT COALESCE(MAX(global_seq), 0) FROM domain_events").Scan(&seq); err != nil {
		return 0, err
	}
	return seq, nil
}
