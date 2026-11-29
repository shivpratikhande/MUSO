import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { EventRecap } from '@muso/shared';
import type { RequestUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { RecapsService } from './recaps.service.js';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: HttpStatus.NOT_FOUND });

/** Spoken event recaps voiced by ElevenLabs. */
@ApiTags('events')
@Controller('events/:id/recap')
export class RecapsController {
  constructor(private readonly recaps: RecapsService) {}

  /** Anyone: approved events that are live or completed. Generated on first request. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get()
  get(@Param('id', uuid) id: string): Promise<EventRecap> {
    return this.recaps.get(id);
  }

  /** Organizer of the event or an admin: generate or regenerate now. */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post()
  @HttpCode(HttpStatus.OK)
  regenerate(@Param('id', uuid) id: string, @CurrentUser() user: RequestUser): Promise<EventRecap> {
    return this.recaps.regenerate(id, user);
  }
}
