import { Body, Controller, Get, Inject, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUserGuard, type AuthenticatedRequest } from '../../../core/auth/index.js';
import { DatabaseService } from '../../../core/database/index.js';
import { validateInput } from '../../../core/http/index.js';
import { RecordToursDto, TourProgressDto } from '../dto/workspace.dto.js';
import { ToursRepository } from '../repositories/tours.repository.js';

@ApiTags('Workspaces')
@ApiBearerAuth()
@UseGuards(AuthenticatedUserGuard)
@Controller('v1/tours')
export class ToursController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ToursRepository) private readonly tours: ToursRepository,
  ) {}

  @Get()
  @ApiOkResponse({ type: [TourProgressDto] })
  list(@Req() request: AuthenticatedRequest) {
    return this.db.forUser(request.identity.id, () => this.tours.list(), true, null);
  }

  @Put()
  @ApiBody({ type: RecordToursDto })
  @ApiOkResponse({ type: [TourProgressDto] })
  async record(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const input = await validateInput(RecordToursDto, body);
    return this.db.forUser(
      request.identity.id,
      () => this.tours.record(input.tourIds, input.outcome),
      false,
      null,
    );
  }
}
