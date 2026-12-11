import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { FinancialCryptoJobs } from '../../../core/crypto/index.js';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedUserGuard, type AuthenticatedRequest } from '../../../core/auth/index.js';
import { DatabaseService } from '../../../core/database/index.js';
import { requireUuid } from '../../../core/rest/index.js';
import { validateInput } from '../../../core/http/index.js';
import {
  CreateWorkspaceDto,
  CompleteWorkspaceOnboardingDto,
  WorkspacePrivacyDto,
  WorkspaceResourceDto,
  TrashedWorkspaceResourceDto,
} from '../dto/workspace.dto.js';
import { WorkspacesService } from '../services/workspaces.service.js';
import { ToursRepository } from '../repositories/tours.repository.js';
@ApiTags('Workspaces')
@ApiBearerAuth()
@UseGuards(AuthenticatedUserGuard)
@Controller('v1/workspaces')
export class WorkspacesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(FinancialCryptoJobs) private readonly cryptoJobs: FinancialCryptoJobs,
    @Inject(ToursRepository) private readonly tours: ToursRepository,
  ) {}
  @Get() @ApiOkResponse({ type: [WorkspaceResourceDto] }) list(@Req() r: AuthenticatedRequest) {
    return this.db.forUser(r.identity.id, () => this.workspaces.list(), false, null);
  }
  @Get('trash') @ApiOkResponse({ type: [TrashedWorkspaceResourceDto] }) trash(
    @Req() r: AuthenticatedRequest,
  ) {
    return this.db.forUser(r.identity.id, () => this.workspaces.trash(), false, null);
  }
  @Delete(':id') @ApiOkResponse({ type: TrashedWorkspaceResourceDto }) archive(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.db.forUser(
      r.identity.id,
      () => this.workspaces.archive(requireUuid(id)),
      false,
      null,
    );
  }
  @Post(':id/restorations') @ApiOkResponse({ type: WorkspaceResourceDto }) restore(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.db.forUser(
      r.identity.id,
      () => this.workspaces.restore(requireUuid(id)),
      false,
      null,
    );
  }
  @Post()
  @ApiBody({ type: CreateWorkspaceDto })
  @ApiCreatedResponse({ type: WorkspaceResourceDto })
  async create(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    const input = await validateInput(CreateWorkspaceDto, body);
    return this.db.forUser(r.identity.id, () => this.workspaces.create(input), false, null);
  }
  @Post(':id/onboarding')
  @ApiBody({ type: CompleteWorkspaceOnboardingDto })
  @ApiCreatedResponse({ type: WorkspaceResourceDto })
  async completeOnboarding(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(CompleteWorkspaceOnboardingDto, body);
    const workspaceId = requireUuid(id);
    return this.db.forUser(
      r.identity.id,
      async () => {
        this.db.requireOwner();
        const result = await this.workspaces.completeOnboarding(workspaceId, input.name);
        if (result.completed && input.encrypted)
          await this.cryptoJobs.schedule(r.identity.id, workspaceId, true);
        if (input.tourOutcome)
          await this.tours.record(['welcome-v1', 'planning-v1'], input.tourOutcome);
        return result.workspace;
      },
      false,
      workspaceId,
    );
  }
  @Get(':id/privacy')
  privacy(@Req() r: AuthenticatedRequest, @Param('id') id: string) {
    return this.cryptoJobs.configuration(r.identity.id, requireUuid(id));
  }
  @Put(':id/privacy')
  @ApiBody({ type: WorkspacePrivacyDto })
  async changePrivacy(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(WorkspacePrivacyDto, body);
    return this.cryptoJobs.schedule(r.identity.id, requireUuid(id), input.encrypted);
  }
}
