import { Module } from '@nestjs/common';
import { AdminEventsController, EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';
import { EventImportService } from './import/event-import.service.js';
import { FirecrawlClient } from './import/firecrawl.client.js';

@Module({
  controllers: [EventsController, AdminEventsController],
  providers: [EventsService, EventImportService, FirecrawlClient],
  exports: [EventsService],
})
export class EventsModule {}
