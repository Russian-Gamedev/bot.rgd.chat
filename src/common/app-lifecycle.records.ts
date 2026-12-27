import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';

export const APP_LIFECYCLE_LAST_START_KEY = 'app:lifecycle:last-start';
export const APP_LIFECYCLE_LAST_STOP_KEY = 'app:lifecycle:last-stop';
export const APP_LIFECYCLE_SCHEMA_VERSION = 2;
const APP_LIFECYCLE_SCHEMA_VERSIONS = [1, APP_LIFECYCLE_SCHEMA_VERSION];

export type StartupReason =
  | 'initial_start'
  | 'new_version'
  | 'container_recreated'
  | 'same_version_restart'
  | 'crash_restart';

export class AppLifecycleStartRecord {
  @IsIn(APP_LIFECYCLE_SCHEMA_VERSIONS)
  schemaVersion: number;

  @IsString()
  instanceId: string;

  @IsOptional()
  @IsString()
  hostname?: string;

  @IsString()
  branch: string;

  @IsString()
  commit: string;

  @IsOptional()
  @IsNumber()
  restartCount?: number;

  @IsString()
  startedAt: string;
}

export class AppLifecycleStopRecord {
  @IsIn(APP_LIFECYCLE_SCHEMA_VERSIONS)
  schemaVersion: number;

  @IsString()
  instanceId: string;

  @IsOptional()
  @IsString()
  hostname?: string;

  @IsString()
  branch: string;

  @IsString()
  commit: string;

  @IsString()
  stoppedAt: string;

  @IsOptional()
  @IsString()
  signal?: string | null;

  @IsBoolean()
  graceful: boolean;
}

export interface AppStartupContext {
  reason: StartupReason;
  currentStart: AppLifecycleStartRecord;
  previousStart?: AppLifecycleStartRecord;
  previousStop?: AppLifecycleStopRecord;
}

export interface StartupLogPayload {
  event: 'app_start';
  reason: StartupReason;
  reasonDescription: string;
  restartCount: number;
  currentInstanceId: string;
  currentHostname: string;
  currentCommit: string;
  currentBranch: string;
  previousInstanceId: string | null;
  previousHostname: string | null;
  previousCommit: string | null;
  previousGraceful: boolean | null;
  previousSignal: string | null;
}

export interface ShutdownLogPayload {
  event: 'app_stop';
  instanceId: string;
  hostname: string;
  commit: string;
  branch: string;
  graceful: boolean;
  signal: string | null;
}

export function determineStartupReason(
  previousStart: AppLifecycleStartRecord | undefined,
  previousStop: AppLifecycleStopRecord | undefined,
  currentCommit: string,
  currentHostname: string,
): StartupReason {
  if (!previousStart) {
    return 'initial_start';
  }

  if (previousStart.commit !== currentCommit) {
    return 'new_version';
  }

  const previousShutdownWasGraceful =
    previousStop?.instanceId === previousStart.instanceId &&
    previousStop.graceful;
  const previousHostname = previousStart.hostname ?? 'unknown';
  const hostnameChanged =
    currentHostname !== 'unknown' &&
    previousHostname !== 'unknown' &&
    previousHostname !== currentHostname;

  if (hostnameChanged) {
    return previousShutdownWasGraceful
      ? 'container_recreated'
      : 'crash_restart';
  }

  return previousShutdownWasGraceful ? 'same_version_restart' : 'crash_restart';
}

export function determineRestartCount(
  previousStart: AppLifecycleStartRecord | undefined,
  currentCommit: string,
  reason: StartupReason,
) {
  if (!previousStart) {
    return 0;
  }

  if (previousStart.commit !== currentCommit) {
    return 0;
  }

  if (reason === 'container_recreated') {
    return 0;
  }

  return (previousStart.restartCount ?? 0) + 1;
}

export function describeStartupReason(reason: StartupReason): string {
  switch (reason) {
    case 'initial_start':
      return 'Первый запуск или состояние в Redis отсутствует';
    case 'new_version':
      return 'Новая версия (деплой)';
    case 'container_recreated':
      return 'Контейнер пересоздан без смены версии';
    case 'same_version_restart':
      return 'Перезапуск той же версии';
    case 'crash_restart':
      return 'Нештатный рестарт после краша';
  }
}

export function createStartupLogPayload(
  startupContext: AppStartupContext,
): StartupLogPayload {
  const previousStopMatches =
    startupContext.previousStop?.instanceId ===
    startupContext.previousStart?.instanceId;

  return {
    event: 'app_start',
    reason: startupContext.reason,
    reasonDescription: describeStartupReason(startupContext.reason),
    restartCount: startupContext.currentStart.restartCount ?? 0,
    currentInstanceId: startupContext.currentStart.instanceId,
    currentHostname: startupContext.currentStart.hostname ?? 'unknown',
    currentCommit: startupContext.currentStart.commit,
    currentBranch: startupContext.currentStart.branch,
    previousInstanceId: startupContext.previousStart?.instanceId ?? null,
    previousHostname: startupContext.previousStart?.hostname ?? null,
    previousCommit: startupContext.previousStart?.commit ?? null,
    previousGraceful: previousStopMatches
      ? (startupContext.previousStop?.graceful ?? null)
      : null,
    previousSignal: previousStopMatches
      ? (startupContext.previousStop?.signal ?? null)
      : null,
  };
}

export function createShutdownLogPayload(
  shutdownRecord: AppLifecycleStopRecord,
): ShutdownLogPayload {
  return {
    event: 'app_stop',
    instanceId: shutdownRecord.instanceId,
    hostname: shutdownRecord.hostname ?? 'unknown',
    commit: shutdownRecord.commit,
    branch: shutdownRecord.branch,
    graceful: shutdownRecord.graceful,
    signal: shutdownRecord.signal ?? null,
  };
}
