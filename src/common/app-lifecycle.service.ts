import { randomUUID } from 'node:crypto';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { type ClassConstructor } from 'class-transformer';
import Redis from 'ioredis';

import { type GitInfo, GitInfoService } from '#common/git-info.service';
import { parseDto } from '#lib/utils';
import {
  APP_LIFECYCLE_LAST_START_KEY,
  APP_LIFECYCLE_LAST_STOP_KEY,
  APP_LIFECYCLE_SCHEMA_VERSION,
  AppLifecycleStartRecord,
  AppLifecycleStopRecord,
  type AppStartupContext,
  createShutdownLogPayload,
  createStartupLogPayload,
  determineRestartCount,
  determineStartupReason,
  type StartupReason,
} from './app-lifecycle.records';
import { MetricsService } from './metrics/metrics.service';

@Injectable()
export class AppLifecycleService
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(AppLifecycleService.name);
  private readonly instanceId = randomUUID();
  private readonly startupReady: Promise<void>;
  private readonly currentGitInfo: GitInfo;

  private resolveStartupReady!: () => void;
  private startupContext?: AppStartupContext;
  private shutdownSaved = false;

  constructor(
    @Inject(Redis) private readonly redis: Redis,
    private readonly gitInfoService: GitInfoService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.currentGitInfo = this.gitInfoService.getGitInfo();
    this.startupReady = new Promise((resolve) => {
      this.resolveStartupReady = resolve;
    });
  }

  async onApplicationBootstrap() {
    try {
      const [previousStart, previousStop] = await Promise.all([
        this.readStartRecord(),
        this.readRecord(AppLifecycleStopRecord, APP_LIFECYCLE_LAST_STOP_KEY),
      ]);

      const currentCommit = this.currentGitInfo.commit;
      const currentHostname = this.getHostname();
      const reason = determineStartupReason(
        previousStart,
        previousStop,
        currentCommit,
        currentHostname,
      );
      const currentStart = this.createStartRecord(
        previousStart,
        reason,
        currentHostname,
      );

      this.startupContext = {
        reason,
        currentStart,
        previousStart,
        previousStop,
      };

      await this.writeRecord(APP_LIFECYCLE_LAST_START_KEY, currentStart);

      this.logger.log(
        `Lifecycle startup ${JSON.stringify(createStartupLogPayload(this.startupContext))}`,
      );
      this.metrics?.recordAppStartup(reason);
      this.metrics?.setBuildInfo(currentStart.branch, currentStart.commit);
      this.metrics?.setAppRestartCount(currentStart.restartCount ?? 0);
      this.metrics?.recordAppLifecycleEvent('startup', 'success');
    } catch (error) {
      this.metrics?.recordAppLifecycleEvent('startup', 'error');
      throw error;
    } finally {
      this.resolveStartupReady();
    }
  }

  async beforeApplicationShutdown(signal?: string) {
    if (this.shutdownSaved) {
      return;
    }

    this.shutdownSaved = true;
    await this.startupReady;

    const shutdownRecord = this.createStopRecord(signal);
    await this.writeRecord(APP_LIFECYCLE_LAST_STOP_KEY, shutdownRecord);

    this.logger.log(
      `Lifecycle shutdown saved ${JSON.stringify(createShutdownLogPayload(shutdownRecord))}`,
    );
    this.metrics?.recordAppLifecycleEvent('shutdown', 'success');
  }

  async getStartupContext(): Promise<AppStartupContext> {
    await this.startupReady;

    if (!this.startupContext) {
      throw new Error('Startup context is not initialized');
    }

    return this.startupContext;
  }

  private createStartRecord(
    previousStart: AppLifecycleStartRecord | undefined,
    reason: StartupReason,
    hostname: string,
  ): AppLifecycleStartRecord {
    return {
      schemaVersion: APP_LIFECYCLE_SCHEMA_VERSION,
      instanceId: this.instanceId,
      hostname,
      branch: this.currentGitInfo.branch,
      commit: this.currentGitInfo.commit,
      restartCount: determineRestartCount(
        previousStart,
        this.currentGitInfo.commit,
        reason,
      ),
      startedAt: new Date().toISOString(),
    };
  }

  private createStopRecord(signal?: string): AppLifecycleStopRecord {
    return {
      schemaVersion: APP_LIFECYCLE_SCHEMA_VERSION,
      instanceId: this.instanceId,
      hostname: this.getHostname(),
      branch: this.currentGitInfo.branch,
      commit: this.currentGitInfo.commit,
      stoppedAt: new Date().toISOString(),
      signal: signal ?? null,
      graceful: true,
    };
  }

  private getHostname(): string {
    return process.env.HOSTNAME?.trim() || 'unknown';
  }

  private async readRecord<T extends object>(
    cls: ClassConstructor<T>,
    key: string,
  ): Promise<T | undefined> {
    const raw = await this.redis.get(key);
    if (!raw) {
      return undefined;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      this.logger.warn(
        `Failed to parse lifecycle record "${key}": ${String(error)}`,
      );
      return undefined;
    }

    const record = parseDto(cls, parsed);
    if (!record) {
      this.logger.warn(
        `Ignoring lifecycle record "${key}": unsupported schema`,
      );
      return undefined;
    }
    return record;
  }

  private async readStartRecord() {
    const record = await this.readRecord(
      AppLifecycleStartRecord,
      APP_LIFECYCLE_LAST_START_KEY,
    );
    if (!record) {
      return undefined;
    }

    return {
      schemaVersion: record.schemaVersion,
      instanceId: record.instanceId,
      hostname: record.hostname ?? 'unknown',
      branch: record.branch,
      commit: record.commit,
      restartCount: record.restartCount ?? 0,
      startedAt: record.startedAt,
    } satisfies AppLifecycleStartRecord;
  }

  private async writeRecord(key: string, value: unknown) {
    await this.redis.set(key, JSON.stringify(value));
  }
}
