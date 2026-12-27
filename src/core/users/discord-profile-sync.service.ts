import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityManager, EntityRepository } from '@mikro-orm/postgresql';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Client, DiscordAPIError, GuildMember, User } from 'discord.js';

import {
  getDefaultAvatar,
  getDisplayAvatar,
  getDisplayBanner,
} from '#lib/utils';
import type { DiscordID } from '#root/lib/types';

import { MemberProfileEntity } from './entities/member-profile.entity';
import { UserProfileEntity } from './entities/user-profile.entity';

const UNKNOWN_USER_CODE = 10013;
const DELETED_USERS_SWEEP_INACTIVE_DAYS = 30;
const DELETED_USERS_SWEEP_FETCH_DELAY_MS = 200;

export interface EnsureMemberProfileResult {
  member: MemberProfileEntity;
  created: boolean;
}

@Injectable()
export class DiscordProfileSyncService {
  private readonly logger = new Logger(DiscordProfileSyncService.name);
  private sweepPromise: Promise<void> | null = null;

  constructor(
    @InjectRepository(UserProfileEntity)
    private readonly userRepository: EntityRepository<UserProfileEntity>,
    @InjectRepository(MemberProfileEntity)
    private readonly memberProfileRepository: EntityRepository<MemberProfileEntity>,
    private readonly em: EntityManager,
    private readonly client: Client,
  ) {}

  async syncUser(discordUser: User): Promise<UserProfileEntity> {
    const userId = BigInt(discordUser.id);
    const user = await this.em.upsert(
      UserProfileEntity,
      {
        user_id: userId,
        username: discordUser.username,
        nickname: null,
        avatar_url: getDisplayAvatar(discordUser),
        banner: getDisplayBanner(discordUser) ?? null,
        banner_alt: null,
        banner_color: discordUser.hexAccentColor ?? '#fff',
        firstJoinedAt: new Date(),
        about: null,
        profileInfo: {},
        birthDate: null,
        lastActiveAt: new Date(),
        updatedAt: new Date(),
      },
      {
        onConflictFields: ['user_id'],
        onConflictMergeFields: [
          'username',
          'avatar_url',
          'banner',
          'banner_color',
          'updatedAt',
        ],
      },
    );

    return user;
  }

  async syncMember(member: GuildMember): Promise<MemberProfileEntity> {
    const user = await this.syncUser(member.user);
    const userId = BigInt(member.user.id);
    const guildId = BigInt(member.guild.id);
    const joinedAt = member.joinedAt ?? new Date();
    const syncedAt = new Date();

    const guildUser = await this.em.upsert(
      MemberProfileEntity,
      {
        user_id: userId,
        guild_id: guildId,
        nickname: member.nickname,
        avatar_url: getDisplayAvatar(member),
        banner: member.bannerURL() ?? null,
        display_color: member.displayHexColor,
        firstJoinedAt: joinedAt,
        highestRoleId: getHighestRoleId(member),
        roleSyncedAt: syncedAt,
        isLeftGuild: false,
        leftAt: null,
        updatedAt: syncedAt,
      },
      {
        onConflictFields: ['user_id', 'guild_id'],
        onConflictMergeFields: [
          'nickname',
          'avatar_url',
          'banner',
          'display_color',
          'highestRoleId',
          'roleSyncedAt',
          'isLeftGuild',
          'leftAt',
          'updatedAt',
        ],
      },
    );

    if (user.firstJoinedAt && joinedAt < user.firstJoinedAt) {
      user.firstJoinedAt = joinedAt;
      await this.em.flush();
    }

    if (guildUser.firstJoinedAt && joinedAt < guildUser.firstJoinedAt) {
      guildUser.firstJoinedAt = joinedAt;
      await this.em.flush();
    }

    return guildUser;
  }

  async syncGuildMemberById(
    guildId: DiscordID,
    userId: DiscordID,
    options: { force?: boolean } = {},
  ): Promise<MemberProfileEntity | null> {
    const guild = await this.client.guilds.fetch(guildId.toString());
    const cached = guild.members.cache.get(userId.toString()) ?? null;
    const member =
      options.force || !cached
        ? await guild.members
            .fetch({ user: userId.toString(), force: true })
            .catch(() => cached)
        : cached;
    if (!member) return null;

    return this.syncMember(member);
  }

  /** Помечает профиль как удалённый в Discord и сбрасывает аватар на дефолт. */
  async markUserDeleted(userId: DiscordID): Promise<void> {
    await this.userRepository.nativeUpdate(
      { user_id: BigInt(userId) },
      {
        discordDeleted: true,
        avatar_url: getDefaultAvatar(userId.toString()),
        updatedAt: new Date(),
      },
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_6AM, {
    name: 'discord-deleted-users-sweep',
  })
  sweepDeletedUsers(): Promise<void> {
    this.sweepPromise ??= this.sweepDeletedUsersInternal().finally(() => {
      this.sweepPromise = null;
    });

    return this.sweepPromise;
  }

  private async sweepDeletedUsersInternal(): Promise<void> {
    const staleBefore = new Date(
      Date.now() - DELETED_USERS_SWEEP_INACTIVE_DAYS * 24 * 60 * 60 * 1000,
    );
    const candidates = await this.userRepository.find({
      discordDeleted: false,
      lastActiveAt: { $lt: staleBefore },
    });

    let deletedCount = 0;
    for (const user of candidates) {
      const isDeleted = await this.client.users
        .fetch(user.user_id.toString())
        .then(
          () => false,
          (error) =>
            error instanceof DiscordAPIError &&
            error.code === UNKNOWN_USER_CODE,
        );

      if (isDeleted) {
        await this.markUserDeleted(user.user_id.toString());
        deletedCount += 1;
      }

      await Bun.sleep(DELETED_USERS_SWEEP_FETCH_DELAY_MS);
    }

    this.logger.log(
      `Deleted users sweep: checked ${candidates.length} inactive profiles, marked ${deletedCount} as deleted.`,
    );
  }

  async ensureUserProfile(userId: DiscordID): Promise<UserProfileEntity> {
    const normalizedUserId = BigInt(userId);
    await this.em.upsert(
      UserProfileEntity,
      this.createDefaultProfileData(normalizedUserId),
      {
        onConflictFields: ['user_id'],
        onConflictAction: 'ignore',
      },
    );

    return this.userRepository.findOneOrFail({ user_id: normalizedUserId });
  }

  async ensureMemberProfile(
    guildId: DiscordID,
    userId: DiscordID,
  ): Promise<EnsureMemberProfileResult> {
    const normalizedGuildId = BigInt(guildId);
    const normalizedUserId = BigInt(userId);

    const existing = await this.memberProfileRepository.findOne({
      user_id: normalizedUserId,
      guild_id: normalizedGuildId,
    });
    if (existing) return { member: existing, created: false };

    await this.ensureUserProfile(normalizedUserId);
    await this.em.upsert(
      MemberProfileEntity,
      {
        user_id: normalizedUserId,
        guild_id: normalizedGuildId,
        firstJoinedAt: new Date(),
      },
      {
        onConflictFields: ['user_id', 'guild_id'],
        onConflictAction: 'ignore',
      },
    );

    const member = await this.memberProfileRepository.findOneOrFail({
      user_id: normalizedUserId,
      guild_id: normalizedGuildId,
    });

    return { member, created: true };
  }

  private createDefaultProfileData(userId: bigint) {
    return {
      user_id: userId,
      username: '',
      nickname: null,
      avatar_url: getDefaultAvatar(userId.toString()),
      banner: null,
      banner_alt: null,
      banner_color: '#fff',
      firstJoinedAt: new Date(),
      about: null,
      profileInfo: {},
      birthDate: null,
      lastActiveAt: new Date(),
    };
  }
}

function getHighestRoleId(member: GuildMember): bigint | null {
  const role = member.roles.cache
    .filter((candidate) => candidate.name !== '@everyone' && !candidate.tags)
    .sort((left, right) => right.position - left.position)
    .first();

  return role ? BigInt(role.id) : null;
}
