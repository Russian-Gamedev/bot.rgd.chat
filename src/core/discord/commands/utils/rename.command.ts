import { Injectable } from '@nestjs/common';
import { GuildMember, InteractionContextType, MessageFlags } from 'discord.js';
import {
  Arguments,
  Context,
  Options,
  SlashCommand,
  type SlashCommandContext,
  TextCommand,
  type TextCommandContext,
} from 'necord';

import { Emojis } from '#config/emojis';
import { GuildEvents, GuildSettings } from '#config/guilds';
import { GuildEventService } from '#core/guilds/events/guild-events.service';
import { GuildSettingsService } from '#core/guilds/settings/guild-settings.service';
import { NicknameService } from '#core/nickname/nickname.service';
import { UserService } from '#core/users/users.service';
import { InsufficientFundsException } from '#core/wallet/wallet.exception';
import { WalletService } from '#core/wallet/wallet.service';
import {
  formatCoins,
  getErrorMessage,
  hideEmbedLink,
  isGuildMember,
} from '#lib/utils';

import { RenameUserDto } from './rename.dto';

const RENAME_BOT_COST = 10_000n;

interface RenameResult {
  error: boolean;
  message: string;
  attachments?: string[];
}

@Injectable()
export class RenameCommands {
  constructor(
    private readonly guildSettingsService: GuildSettingsService,
    private readonly guildEventService: GuildEventService,
    private readonly walletService: WalletService,
    private readonly userService: UserService,
    private readonly nicknameService: NicknameService,
  ) {}

  @SlashCommand({
    name: 'rn',
    description: 'Rename a user',
    contexts: [InteractionContextType.Guild],
  })
  async renameUserSlashCommand(
    @Context() [interaction]: SlashCommandContext,
    @Options() dto: RenameUserDto,
  ) {
    const target = dto.member;
    const new_name = dto.new_name;

    if (!isGuildMember(interaction.member)) {
      await interaction.reply({
        content: 'Команда доступна только на сервере.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const member = interaction.member;

    const {
      error,
      message,
      attachments = [],
    } = await this.renameUser(member, target, new_name, dto.lock);

    const attach = hideEmbedLink(attachments?.join('\n'));

    await interaction.reply({
      content: message + attach,
      flags: error ? MessageFlags.Ephemeral : undefined,
    });
  }

  @TextCommand({
    name: 'rn',
    description: 'Rename a user',
  })
  async renameUserTextCommand(
    @Context() [message]: TextCommandContext,
    @Arguments() args: string[],
  ) {
    if (!message.guild) return;

    const target = message.mentions.members?.first();
    if (!target) return;

    const new_nickname = args.slice(1).join(' ');
    if (!new_nickname) {
      await message.reply({
        content: 'Укажите новое имя',
      });
      return;
    }

    const targetMember = await message.guild.members.fetch(target);

    const { message: replyMessage, attachments = [] } = await this.renameUser(
      message.member!,
      targetMember,
      new_nickname,
    );

    const attach = hideEmbedLink(attachments?.join('\n'));

    await message.reply({
      content: replyMessage + attach,
    });
  }

  private async renameUser(
    executor_member: GuildMember,
    target_member: GuildMember,
    new_nickname: string,
    lock?: string,
  ): Promise<RenameResult> {
    const guild = executor_member.guild;
    if (!guild) {
      throw new Error('Guild not found');
    }

    const activeRoleId = await this.guildSettingsService.getString(
      BigInt(guild.id),
      GuildSettings.ActiveRoleId,
    );
    if (!activeRoleId) {
      return {
        error: true,
        message: 'Такой роли нет, которая требуется ... что?',
      };
    }

    if (!executor_member.roles.cache.has(activeRoleId)) {
      return {
        error: true,
        message: `У вас нет роли <@&${activeRoleId}>`,
      };
    }

    const hasLockedNickname = await this.nicknameService.hasLockedNickname(
      BigInt(guild.id),
      BigInt(target_member.id),
    );
    if (hasLockedNickname) {
      return {
        error: true,
        message: 'У пользователя заблокирован никнейм',
      };
    }

    if (target_member.id === guild.client.user.id) {
      return this.renameBot(executor_member, target_member, new_nickname);
    }

    if (target_member.id === guild.ownerId) {
      return {
        error: false,
        message: `<@${executor_member.id}> пытался переименовать <@${guild.ownerId}> в \`${new_nickname}\`, но у него не получилось.`,
      };
    }

    if (lock) {
      return this.renameLockedUser(
        executor_member,
        target_member,
        new_nickname,
        lock,
      );
    }

    const previous_nickname =
      target_member.nickname ?? target_member.user.username;

    let message = await this.guildEventService.getRandom(
      GuildEvents.MEMBER_SET_NAME,
      {
        user: `**${previous_nickname}**`,
        nickname: `**${new_nickname}**`,
        guildId: guild.id,
      },
    );

    message ??= `Пользователь ${previous_nickname} теперь ${new_nickname}`;

    try {
      await target_member.setNickname(
        new_nickname,
        `${message}. By ${executor_member.user.username}`,
      );
    } catch (error) {
      if (error instanceof Error) {
        return {
          error: true,
          message: `Не удалось переименовать пользователя: ${error.message}`,
        };
      }
    }

    return {
      error: false,
      message,
    };
  }

  private async renameBot(
    executor_member: GuildMember,
    target_member: GuildMember,
    new_nickname: string,
  ): Promise<RenameResult> {
    const user = await this.userService.findOrCreate(
      BigInt(executor_member.guild.id),
      BigInt(executor_member.id),
    );

    try {
      await this.walletService.debit(
        user.user_id,
        RENAME_BOT_COST,
        'rename-bot',
        {
          guildId: user.guild_id,
          metadata: { new_nickname },
        },
      );
    } catch (error) {
      if (error instanceof InsufficientFundsException) {
        return {
          error: true,
          message: `Недостаточно монет. Нужно: ${RENAME_BOT_COST}`,
        };
      }
      throw error;
    }

    try {
      await target_member.setNickname(
        new_nickname,
        `Renamed by ${executor_member.user.username} for ${formatCoins(RENAME_BOT_COST)} coins`,
      );
    } catch (error) {
      await this.walletService.credit(
        user.user_id,
        RENAME_BOT_COST,
        'rename-bot-refund',
        {
          guildId: user.guild_id,
          metadata: {
            error: getErrorMessage(error),
          },
        },
      );
      return {
        error: true,
        message: `Не удалось переименовать бота: ${getErrorMessage(error)}`,
      };
    }

    return {
      error: false,
      message: `Бот переименован в \`${new_nickname}\` за ${formatCoins(RENAME_BOT_COST)} ${Emojis.CoinAnimated}`,
      attachments: [
        'https://tenor.com/view/when-the-money-vince-mcmahon-big-chungus-wwe-gif-16018373',
      ],
    };
  }

  private async renameLockedUser(
    executor_member: GuildMember,
    target_member: GuildMember,
    new_nickname: string,
    lock?: string,
  ): Promise<RenameResult> {
    const lockDuration = lock ? parseInt(lock, 10) : 0;
    if (lockDuration <= 0) {
      return {
        error: true,
        message: 'Некорректная длительность блокировки',
      };
    }

    const lockCost = BigInt(lockDuration) * 100_000n;
    const user = await this.userService.findOrCreate(
      BigInt(executor_member.guild.id),
      BigInt(executor_member.id),
    );

    try {
      await this.walletService.debit(user.user_id, lockCost, 'lock-nickname', {
        guildId: user.guild_id,
        metadata: { new_nickname, lock_duration: lockDuration },
      });
    } catch (error) {
      if (error instanceof InsufficientFundsException) {
        return {
          error: true,
          message: `Недостаточно монет для блокировки никнейма. Нужно: ${formatCoins(lockCost)}`,
        };
      }
      throw error;
    }

    await this.nicknameService.setLockedNickname(
      BigInt(executor_member.guild.id),
      BigInt(target_member.id),
      new_nickname,
      lockDuration * 3600,
      BigInt(executor_member.id),
      lockCost,
    );

    const durationText = `<t:${Math.floor(Date.now() / 1000) + lockDuration * 3600}:R>`;

    return {
      error: false,
      message: `Участник <@${target_member.user.id}> изменён на \`${new_nickname}\` и заблокирован до ${durationText} за ${formatCoins(lockCost)} ${Emojis.CoinAnimated}`,
    };
  }
}
