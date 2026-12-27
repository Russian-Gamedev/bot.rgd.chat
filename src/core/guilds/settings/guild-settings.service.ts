import { EntityRepository } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import { Injectable } from '@nestjs/common';
import { Client, type SendableChannels } from 'discord.js';
import { GuildSettings } from '#config/guilds';
import type { DiscordID } from '#root/lib/types';

import { GuildSettingsEntity } from './entities/guild-settings.entity';

@Injectable()
export class GuildSettingsService {
  constructor(
    @InjectRepository(GuildSettingsEntity)
    private readonly guildSettingsRepository: EntityRepository<
      GuildSettingsEntity<unknown>
    >,
    private readonly discord: Client,
  ) {}

  async getString(
    guildId: DiscordID,
    key: string,
    fallback: string | null = null,
  ): Promise<string | null> {
    const value = await this.findValue(guildId, key);
    return typeof value === 'string' ? value : fallback;
  }

  async getBoolean(
    guildId: DiscordID,
    key: string,
    fallback: boolean = false,
  ): Promise<boolean> {
    const value = await this.findValue(guildId, key);
    return this.asBoolean(value) || fallback;
  }

  async getNumber(
    guildId: DiscordID,
    key: string,
    fallback: number,
  ): Promise<number> {
    const value = await this.findValue(guildId, key);
    return this.asNumber(value, fallback);
  }

  private async findValue(guildId: DiscordID, key: string): Promise<unknown> {
    const setting = await this.guildSettingsRepository.findOne({
      guild_id: guildId,
      key,
    });
    return setting?.value;
  }

  async setSetting<T>(
    guildId: DiscordID,
    key: string,
    value: T,
  ): Promise<void> {
    guildId = BigInt(guildId);

    let setting = await this.guildSettingsRepository.findOne({
      guild_id: guildId,
      key,
    });
    if (!setting) {
      setting = new GuildSettingsEntity<T>();
      setting.guild_id = guildId;
      setting.key = key;
    }
    setting.value = value;
    await this.guildSettingsRepository.upsert(setting);
  }

  async deleteSetting(guildId: DiscordID, key: string): Promise<void> {
    await this.guildSettingsRepository.nativeDelete({ guild_id: guildId, key });
  }

  /// most used settings
  async getEventMessageChannel(
    guildId: DiscordID,
  ): Promise<SendableChannels | null> {
    const channelId = await this.getString(
      guildId,
      GuildSettings.EventMessageChannel,
    );
    if (!channelId) return null;
    const guild = await this.discord.guilds
      .fetch(String(guildId))
      .catch(() => null);
    if (!guild) return null;

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isSendable()) return null;
    return channel;
  }
  async getActiveRole(guildId: DiscordID) {
    const roleId = await this.getString(guildId, GuildSettings.ActiveRoleId);
    if (!roleId) return null;
    const guild = await this.discord.guilds
      .fetch(String(guildId))
      .catch(() => null);
    if (!guild) return null;

    const role = await guild.roles.fetch(roleId).catch(() => null);
    if (!role) return null;
    return role;
  }

  async getGuildsWithEnabledFeature<Key extends string>(
    featureKey: Key,
  ): Promise<string[]> {
    const settings = await this.guildSettingsRepository.find({
      key: featureKey,
    });

    return settings
      .filter((setting) => this.asBoolean(setting.value))
      .map((setting) => String(setting.guild_id));
  }

  asBoolean(value: unknown): boolean {
    return value === true || value === 'true';
  }

  asNumber(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }

    return fallback;
  }
}
