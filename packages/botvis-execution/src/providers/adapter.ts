import type {
  ContextSnapshot,
  ProviderCapabilities,
  ProviderHealth,
  ProviderRun,
  ResumeRunInput,
  RunEvent,
  StartRunInput,
  UsageSnapshot,
} from "../types.ts";

/**
 * Section 10.5 ProviderAdapter contract.
 */
export interface ProviderAdapter {
  capabilities(): Promise<ProviderCapabilities>;
  startRun(input: StartRunInput): Promise<ProviderRun>;
  streamEvents(runId: string): AsyncIterable<RunEvent>;
  pauseRun(runId: string): Promise<void>;
  cancelRun(runId: string): Promise<void>;
  snapshotContext(runId: string): Promise<ContextSnapshot>;
  resumeRun(input: ResumeRunInput): Promise<ProviderRun>;
  getUsage(accountId: string): Promise<UsageSnapshot>;
  healthCheck(): Promise<ProviderHealth>;
}

/**
 * Optional deterministic control extensions supported by local/test adapters.
 */
export interface ControllableProviderAdapter extends ProviderAdapter {
  completeRun?(runId: string, summary?: string): Promise<ProviderRun>;
  failRun?(runId: string, errorCode: string, message: string): Promise<ProviderRun>;
}

/**
 * Descriptor returned by an upstream host provider registry (such as Up.computer's
 * 11 built-in drivers: claude, codex, cursor, grok, fx, opencode, antigravity, kiro, pi, muse, acp-registry).
 */
export interface UpstreamProviderDescriptor {
  provider: string;
  displayName: string;
  models: string[];
  defaultModel: string;
  tools?: string[] | undefined;
  supportsStreaming?: boolean | undefined;
  supportsPause?: boolean | undefined;
  supportsNativeResume?: boolean | undefined;
  supportsWorktree?: boolean | undefined;
  supportsContextInjection?: boolean | undefined;
  cliBinary?: string | null | undefined;
}

/**
 * Bridge interface allowing `botvis-server` to delegate ProviderAdapter calls directly
 * to the host server's real `ProviderRegistry` and built-in drivers without coupling
 * `@botvis/execution` to Effect or server internals.
 */
export interface UpstreamProviderBridge {
  listProviders(): Promise<UpstreamProviderDescriptor[]>;
  startRun(provider: string, input: StartRunInput): Promise<ProviderRun>;
  streamEvents(provider: string, runId: string): AsyncIterable<RunEvent>;
  pauseRun(provider: string, runId: string): Promise<void>;
  cancelRun(provider: string, runId: string): Promise<void>;
  snapshotContext(provider: string, runId: string): Promise<ContextSnapshot>;
  resumeRun(provider: string, input: ResumeRunInput): Promise<ProviderRun>;
  getUsage(provider: string, accountId: string): Promise<UsageSnapshot>;
  healthCheck(provider: string): Promise<ProviderHealth>;
}

/**
 * ProviderAdapter backed by an `UpstreamProviderBridge` for a single upstream driver.
 */
export class BridgedUpstreamProviderAdapter implements ProviderAdapter {
  private readonly bridge: UpstreamProviderBridge;
  private readonly descriptor: UpstreamProviderDescriptor;

  constructor(bridge: UpstreamProviderBridge, descriptor: UpstreamProviderDescriptor) {
    this.bridge = bridge;
    this.descriptor = descriptor;
  }

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      provider: this.descriptor.provider.toLowerCase(),
      displayName: this.descriptor.displayName,
      models: [...this.descriptor.models],
      defaultModel: this.descriptor.defaultModel,
      tools: [...(this.descriptor.tools ?? ["read", "write", "shell", "git"])],
      supportsStreaming: this.descriptor.supportsStreaming ?? true,
      supportsPause: this.descriptor.supportsPause ?? true,
      supportsNativeResume: this.descriptor.supportsNativeResume ?? true,
      supportsWorktree: this.descriptor.supportsWorktree ?? true,
      supportsContextInjection: this.descriptor.supportsContextInjection ?? true,
      cliBinary: this.descriptor.cliBinary ?? null,
      executionModes: ["cli", "deterministic"],
    };
  }

  startRun(input: StartRunInput): Promise<ProviderRun> {
    return this.bridge.startRun(this.descriptor.provider, input);
  }

  streamEvents(runId: string): AsyncIterable<RunEvent> {
    return this.bridge.streamEvents(this.descriptor.provider, runId);
  }

  pauseRun(runId: string): Promise<void> {
    return this.bridge.pauseRun(this.descriptor.provider, runId);
  }

  cancelRun(runId: string): Promise<void> {
    return this.bridge.cancelRun(this.descriptor.provider, runId);
  }

  snapshotContext(runId: string): Promise<ContextSnapshot> {
    return this.bridge.snapshotContext(this.descriptor.provider, runId);
  }

  resumeRun(input: ResumeRunInput): Promise<ProviderRun> {
    return this.bridge.resumeRun(this.descriptor.provider, input);
  }

  getUsage(accountId: string): Promise<UsageSnapshot> {
    return this.bridge.getUsage(this.descriptor.provider, accountId);
  }

  healthCheck(): Promise<ProviderHealth> {
    return this.bridge.healthCheck(this.descriptor.provider);
  }
}

export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  register(provider: string, adapter: ProviderAdapter): void {
    this.adapters.set(provider.toLowerCase(), adapter);
  }

  unregister(provider: string): boolean {
    return this.adapters.delete(provider.toLowerCase());
  }

  /**
   * Registers all drivers exposed by an `UpstreamProviderBridge`, optionally overriding
   * existing local fallback adapters with the live upstream drivers.
   */
  async registerUpstreamBridge(
    bridge: UpstreamProviderBridge,
    options: { overwrite?: boolean | undefined } = {},
  ): Promise<string[]> {
    const descriptors = await bridge.listProviders();
    const registered: string[] = [];
    for (const descriptor of descriptors) {
      const key = descriptor.provider.toLowerCase();
      if (!options.overwrite && this.adapters.has(key)) continue;
      this.register(key, new BridgedUpstreamProviderAdapter(bridge, descriptor));
      registered.push(key);
    }
    return registered;
  }

  get(provider: string): ProviderAdapter | undefined {
    return this.adapters.get(provider.toLowerCase());
  }

  require(provider: string): ProviderAdapter {
    const adapter = this.get(provider);
    if (!adapter) {
      throw new Error(`Provider adapter "${provider}" is not registered`);
    }
    return adapter;
  }

  has(provider: string): boolean {
    return this.adapters.has(provider.toLowerCase());
  }

  listNames(): string[] {
    return Array.from(this.adapters.keys());
  }

  async listCapabilities(): Promise<ProviderCapabilities[]> {
    const results: ProviderCapabilities[] = [];
    for (const adapter of this.adapters.values()) {
      results.push(await adapter.capabilities());
    }
    return results;
  }

  async healthCheckAll(): Promise<ProviderHealth[]> {
    const results: ProviderHealth[] = [];
    for (const adapter of this.adapters.values()) {
      results.push(await adapter.healthCheck());
    }
    return results;
  }

  async listProvidersWithHealth(): Promise<
    Array<{ capabilities: ProviderCapabilities; health: ProviderHealth }>
  > {
    const results: Array<{ capabilities: ProviderCapabilities; health: ProviderHealth }> = [];
    for (const adapter of this.adapters.values()) {
      const [capabilities, health] = await Promise.all([
        adapter.capabilities(),
        adapter.healthCheck(),
      ]);
      results.push({ capabilities, health });
    }
    return results;
  }
}
