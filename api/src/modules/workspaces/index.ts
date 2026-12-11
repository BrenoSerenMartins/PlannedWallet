import { SharingService } from './services/sharing.service.js';
import { SharingController } from './controllers/sharing.controller.js';
import { Module } from '@nestjs/common';
import { WorkspacesController } from './controllers/workspaces.controller.js';
import { WorkspacesService } from './services/workspaces.service.js';
import { WorkspacesRepository } from './repositories/workspaces.repository.js';
import { ToursController } from './controllers/tours.controller.js';
import { ToursRepository } from './repositories/tours.repository.js';
@Module({
  controllers: [WorkspacesController, SharingController, ToursController],
  providers: [WorkspacesService, WorkspacesRepository, SharingService, ToursRepository],
})
export class WorkspacesModule {}
