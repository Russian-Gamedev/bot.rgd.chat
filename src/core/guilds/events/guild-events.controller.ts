import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { GuildEvents, GuildEventsParameters } from '#config/guilds';
import { getActorUserId } from '#core/permissions/actor-user-id';
import { Actor } from '#core/permissions/permissions.decorator';
import { ActorAuthGuard } from '#core/permissions/permissions.guard';
import { type AuthenticatedActor } from '#core/permissions/permissions.types';
import { WalletService } from '#core/wallet/wallet.service';

import { CreateEventDto, UpdateEventDto } from './dto/guild-event.dto';
import {
  GUILD_EVENT_COST,
  GUILD_EVENT_UPDATE_COST,
} from './guild-events.constants';
import {
  GuildEventDataUpdate,
  GuildEventService,
} from './guild-events.service';

@Controller('events')
@UseGuards(ActorAuthGuard)
export class GuildEventsController {
  constructor(
    private readonly guildEventService: GuildEventService,
    private readonly walletService: WalletService,
  ) {}

  @Get()
  async getEventsList() {
    return Object.values(GuildEvents);
  }

  @Get('list')
  async listEvents() {
    return this.guildEventService.listEvents();
  }

  @Get(':event')
  async getRandomEvent(
    @Param('event') event: string,
    @Query() params: Record<string, string>,
  ) {
    const guildEvent = Object.values(GuildEvents).find(
      (candidate) => candidate === event,
    );
    if (!guildEvent) throw new NotFoundException('Event not found.');
    const eventTemplate = await this.guildEventService.getRandom(
      guildEvent,
      params,
    );
    if (!eventTemplate)
      throw new NotFoundException(`No templates found for event "${event}"`);

    return { message: eventTemplate };
  }

  @Post()
  async addEvent(
    @Actor() actor: AuthenticatedActor,
    @Body() dto: CreateEventDto,
  ) {
    const problems = GuildEventService.validateTemplate(
      dto.message,
      GuildEventsParameters[dto.event],
    );

    if (problems.length) {
      throw new BadRequestException(`Invalid template: ${problems.join('; ')}`);
    }

    const userId = getActorUserId(actor);
    const tx = await this.walletService.debit(
      userId,
      GUILD_EVENT_COST,
      'events:add',
    );
    const template = await this.guildEventService.addEvent(
      dto.event,
      dto.message,
      dto.attachments ?? null,
      BigInt(userId),
    );

    return {
      id: template.id,
      event: template.event,
      message: template.message,
      attachments: template.attachments,
      author: template.author,
      balance_after: tx.balance_after.toString(),
    };
  }

  @Patch(':id')
  async updateEvent(
    @Actor() actor: AuthenticatedActor,
    @Param('id') id: string,
    @Body() dto: UpdateEventDto,
  ) {
    const userId = getActorUserId(actor);
    const authorId = BigInt(userId);
    const current = await this.guildEventService.findOwn(id, authorId);
    if (!current) throw new NotFoundException('Event template not found');

    const targetEvent = dto.event ?? current.event;
    const targetMessage = dto.message ?? current.message;
    const problems = GuildEventService.validateTemplate(
      targetMessage,
      GuildEventsParameters[targetEvent],
    );
    if (problems.length) {
      throw new BadRequestException(`Invalid template: ${problems.join('; ')}`);
    }

    const tx = await this.walletService.debit(
      userId,
      GUILD_EVENT_UPDATE_COST,
      'events:update',
    );

    const data: GuildEventDataUpdate = {};
    if (dto.event !== undefined) {
      data.event = dto.event;
    }
    if (dto.message !== undefined) {
      data.message = dto.message;
    }
    if (dto.attachments !== undefined) {
      if (dto.attachments.length > 0) {
        data.attachments = dto.attachments;
      } else {
        data.attachments = null;
      }
    }

    const updated = await this.guildEventService.updateEvent(
      id,
      data,
      authorId,
    );
    if (!updated) throw new NotFoundException('Event template not found');

    return {
      id: updated.id,
      event: updated.event,
      message: updated.message,
      attachments: updated.attachments,
      author: updated.author,
      balance_after: tx.balance_after.toString(),
    };
  }

  @Delete(':id')
  async removeEvent(
    @Actor() actor: AuthenticatedActor,
    @Param('id') id: string,
  ) {
    const authorId = BigInt(getActorUserId(actor));
    const removed = await this.guildEventService.removeEvent(id, authorId);
    if (!removed) throw new NotFoundException('Event template not found');
    return { removed };
  }
}
