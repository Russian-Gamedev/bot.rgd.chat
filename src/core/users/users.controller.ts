import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { NodeResponse } from '@nestjs/platform-node';
import { getActorUserId } from '#core/permissions/actor-user-id';
import { Actor } from '#core/permissions/permissions.decorator';
import { ActorAuthGuard } from '#core/permissions/permissions.guard';
import { type AuthenticatedActor } from '#core/permissions/permissions.types';
import { ProjectListQueryDto } from '#core/projects/dto/projects.dto';
import { ProjectsService } from '#core/projects/projects.service';
import { replaceImageExtension } from '#lib/utils/discord';

import { CurrentUserProfileDto } from './dto/current-user-profile.dto';
import { PatchCurrentUserProfileDto } from './dto/patch-current-user-profile.dto';
import { UserSearchQueryDto } from './dto/user-search-query.dto';
import { UserSearchResultDto } from './dto/user-search-result.dto';
import { PublicProfileService } from './public-profile.service';
import { UserService } from './users.service';

const AVATAR_EXTENSIONS = new Set(['png', 'webp', 'gif']);

@Controller('users')
export class UsersController {
  constructor(
    private readonly userService: UserService,
    private readonly publicProfileService: PublicProfileService,
    private readonly projectsService: ProjectsService,
  ) {}

  @Get('me')
  @UseGuards(ActorAuthGuard)
  async getMe(@Actor() actor: AuthenticatedActor) {
    const userId = getActorUserId(actor);
    return this.publicProfileService.getCurrentUserProfile(userId, actor);
  }

  @Patch('me')
  @UseGuards(ActorAuthGuard)
  async patchMe(
    @Actor() actor: AuthenticatedActor,
    @Body() dto: PatchCurrentUserProfileDto,
  ): Promise<CurrentUserProfileDto> {
    const userId = getActorUserId(actor);
    const profile = await this.userService.updateProfileInfo(userId, dto);
    await this.publicProfileService.invalidateProfileCache(profile);
    return this.publicProfileService.getCurrentUserProfile(userId, actor);
  }

  @Get('search')
  search(@Query() query: UserSearchQueryDto): Promise<UserSearchResultDto[]> {
    return this.userService.searchProfiles(query.q);
  }

  @Get(':id_or_username/projects')
  async getProjects(
    @Param('id_or_username') lookup: string,
    @Query() query: ProjectListQueryDto,
  ) {
    const profile = await this.userService.lookupProfile(lookup);
    if (!profile?.profilePublic) {
      throw new NotFoundException('User profile was not found.');
    }
    return this.projectsService.listByUser(profile.user_id.toString(), query);
  }

  @Get('visibility')
  async getVisibility(@Query('ids') ids = '') {
    const requestedIds = ids
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, 100);

    return this.userService.getProfilesVisibility(requestedIds);
  }

  @Get(':id')
  async getById(@Param('id') id: string, @Res() res: NodeResponse) {
    const ext = id.split('.').at(-1);
    if (ext && AVATAR_EXTENSIONS.has(ext)) {
      const lookup = id.slice(0, id.length - ext.length - 1);
      const profile = await this.publicProfileService.getPublicProfile(lookup);
      return res.redirect(308, replaceImageExtension(profile.avatarUrl, ext));
    }

    const profile = await this.publicProfileService.getPublicProfile(id);
    return res.json(profile);
  }
}
