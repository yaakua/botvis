package shell

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResolveQuitPromptDialog(t *testing.T) {
	runID := "run-1"
	task := RunningTaskItem{
		EnvironmentID: "env-local",
		ThreadID:      "thread-1",
		RunID:         &runID,
		Title:         "Refactor auth",
		Kind:          "thread",
	}

	if _, ok := resolveQuitPromptDialog(RunningTasksState{
		ConfirmQuitWithRunningTasks: true,
		Tasks:                       nil,
	}); ok {
		t.Fatal("expected no prompt when no tasks are running")
	}

	if _, ok := resolveQuitPromptDialog(RunningTasksState{
		ConfirmQuitWithRunningTasks: false,
		Tasks:                       []RunningTaskItem{task},
	}); ok {
		t.Fatal("expected no prompt when confirmQuitWithRunningTasks is disabled")
	}

	cfg, ok := resolveQuitPromptDialog(RunningTasksState{
		ConfirmQuitWithRunningTasks: true,
		Tasks:                       []RunningTaskItem{task},
		Labels: &QuitPromptLabels{
			Title:   "确认退出 Botvis？",
			Message: "当前有 1 个任务正在运行。",
			Cancel:  "取消",
			Quit:    "强制退出",
		},
	})
	if !ok {
		t.Fatal("expected prompt when confirmQuitWithRunningTasks is enabled and tasks are running")
	}
	if cfg.Title != "确认退出 Botvis？" || cfg.Cancel != "取消" || cfg.Quit != "强制退出" {
		t.Fatalf("unexpected localized prompt config: %+v", cfg)
	}
}

func TestAssetHandlerRunningTasksAndInterruptedPersistenceIPC(t *testing.T) {
	stateDir := t.TempDir()
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: stateDir,
		BridgeNonce:     "test-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	var received RunningTasksState
	h.SetNativeHooks(NativeShellHooks{
		SetRunningTasksState: func(state RunningTasksState) {
			received = state
		},
	})

	runID := "run-42"
	payload := RunningTasksState{
		ConfirmQuitWithRunningTasks: true,
		Tasks: []RunningTaskItem{
			{
				EnvironmentID: "env-1",
				ThreadID:      "thread-1",
				RunID:         &runID,
				Title:         "Fix login bug",
				Subtitle:      "botvis",
				Kind:          "thread",
			},
		},
	}

	body, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"setRunningTasksState", bytes.NewReader(body))
	req.Header.Set(BridgeNonceHeader, "test-nonce")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("setRunningTasksState status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !received.ConfirmQuitWithRunningTasks || len(received.Tasks) != 1 || received.Tasks[0].ThreadID != "thread-1" {
		t.Fatalf("unexpected hook state: %+v", received)
	}

	if err := h.SaveInterruptedTasks(received.Tasks); err != nil {
		t.Fatalf("SaveInterruptedTasks: %v", err)
	}

	getReq := httptest.NewRequest(http.MethodPost, IPCPrefix+"getInterruptedTasks", nil)
	getReq.Header.Set(BridgeNonceHeader, "test-nonce")
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("getInterruptedTasks status = %d", getRec.Code)
	}
	var snapshot InterruptedTasksSnapshot
	if err := json.Unmarshal(getRec.Body.Bytes(), &snapshot); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if snapshot.InterruptedAt == "" || len(snapshot.Tasks) != 1 || snapshot.Tasks[0].ThreadID != "thread-1" {
		t.Fatalf("unexpected snapshot: %+v", snapshot)
	}

	clearReq := httptest.NewRequest(http.MethodPost, IPCPrefix+"clearInterruptedTasks", nil)
	clearReq.Header.Set(BridgeNonceHeader, "test-nonce")
	clearRec := httptest.NewRecorder()
	h.ServeHTTP(clearRec, clearReq)
	if clearRec.Code != http.StatusOK {
		t.Fatalf("clearInterruptedTasks status = %d", clearRec.Code)
	}

	after, err := h.LoadInterruptedTasks()
	if err != nil {
		t.Fatalf("LoadInterruptedTasks after clear: %v", err)
	}
	if after != nil {
		t.Fatalf("expected nil snapshot after clear, got %+v", after)
	}
}
