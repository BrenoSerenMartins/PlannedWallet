import { StatementClosureDto } from '../../../core/integration/resource-dto.js';
import { ImportQueueService } from '../services/import-queue.service.js';
import type { Response } from 'express';
import { ImportConfirmationDto } from '../dto/import-confirmation.dto.js';
import { SettlementMatchResourceDto } from '../../../core/integration/index.js';
import { SettlementMatchingService } from '../services/settlement-matching.service.js';
import { ImportReprocessingService } from '../services/import-reprocessing.service.js';
import { ApiOkResponse, ApiCreatedResponse } from '@nestjs/swagger';
import { ImportBatchResourceDto } from '../../../core/integration/index.js';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UnprocessableEntityException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUserGuard, type AuthenticatedRequest } from '../../../core/auth/index.js';
import { DatabaseService } from '../../../core/database/index.js';
import { validateInput } from '../../../core/http/index.js';
import { requireUuid } from '../../../core/rest/index.js';
import { ImportsService } from '../services/imports.service.js';
import {
  StatementClosureInputDto,
  BulkReviewDto,
  ReviewItemDto,
  ConfirmImportDto,
  ReprocessImportDto,
} from '../dto/import.dto.js';
@ApiTags('Imports')
@ApiBearerAuth()
@UseGuards(AuthenticatedUserGuard)
@Controller('v1/imports')
export class ImportsController {
  constructor(
    @Inject(SettlementMatchingService) private readonly matching: SettlementMatchingService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ImportsService) private readonly imports: ImportsService,
    @Inject(ImportReprocessingService) private readonly reprocessing: ImportReprocessingService,
    @Inject(ImportQueueService) private readonly queue?: ImportQueueService,
  ) {}
  @Get() list(@Req() r: AuthenticatedRequest) {
    return this.db.forUser(r.identity.id, () => this.imports.list());
  }
  @Get('preferences')
  preferences(@Req() r: AuthenticatedRequest) {
    return this.queue!.preference(r.identity.id);
  }
  @Put('preferences')
  updatePreferences(@Req() r: AuthenticatedRequest, @Body('automatic') automatic: boolean) {
    if (typeof automatic !== 'boolean')
      throw new UnprocessableEntityException('Informe o modo de importação.');
    return this.queue!.preference(r.identity.id, automatic);
  }
  @Get('jobs')
  jobs(@Req() r: AuthenticatedRequest) {
    return this.queue!.list(r.identity.id);
  }
  @Get('jobs/:id')
  job(@Req() r: AuthenticatedRequest, @Param('id') id: string) {
    return this.queue!.status(r.identity.id, requireUuid(id));
  }
  @Get('jobs/:id/review-source')
  reviewSource(@Req() r: AuthenticatedRequest, @Param('id') id: string) {
    return this.queue!.reviewSource(r.identity.id, requireUuid(id));
  }
  @Post('jobs/:id/review-link')
  linkReview(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body('kind') kind: string,
    @Body('resourceId') resourceId: string,
  ) {
    if (kind !== 'statement' && kind !== 'invoice')
      throw new UnprocessableEntityException('Tipo de prévia inválido.');
    return this.queue!.linkReview(r.identity.id, requireUuid(id), kind, requireUuid(resourceId));
  }
  @Post('jobs/:id/retry')
  retryJob(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body('password') password?: string,
    @Body('cpf') cpf?: string,
  ) {
    return this.queue!.retry(r.identity.id, requireUuid(id), { password, cpf });
  }
  @Post('jobs')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2 } }),
  )
  enqueue(
    @Req() r: AuthenticatedRequest,
    @UploadedFile() file: Express.Multer.File,
    @Body('password') password?: string,
    @Body('cpf') cpf?: string,
  ) {
    if (!file?.size) throw new UnprocessableEntityException('Selecione um arquivo com conteúdo.');
    return this.queue!.enqueue(r.identity.id, file, password, cpf);
  }
  @Get('failures')
  failures(@Req() r: AuthenticatedRequest) {
    return this.db.forUser(r.identity.id, () =>
      this.db.query(
        'SELECT id,file_name AS "fileName",reason,created_at AS "createdAt" FROM wallet.import_failures ORDER BY created_at DESC LIMIT 100',
      ),
    );
  }
  @Get(':id') @ApiOkResponse({ type: ImportBatchResourceDto }) get(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.db.forUser(r.identity.id, () => this.imports.preview(requireUuid(id)));
  }
  @Get(':id/matches')
  @ApiOkResponse({ type: [SettlementMatchResourceDto] })
  matches(@Req() r: AuthenticatedRequest, @Param('id') id: string) {
    return this.db.forUser(r.identity.id, () => this.matching.preview(requireUuid(id)), true);
  }
  @Get('transaction-sources/:transactionId')
  @ApiOkResponse({ type: [SettlementMatchResourceDto] })
  transactionSources(@Req() r: AuthenticatedRequest, @Param('transactionId') id: string) {
    return this.db.forUser(
      r.identity.id,
      () => this.matching.transactionSources(requireUuid(id)),
      true,
    );
  }
  @Post()
  @ApiCreatedResponse({ type: ImportBatchResourceDto })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'accountId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        accountId: { type: 'string', format: 'uuid' },
        password: { type: 'string', format: 'password', maxLength: 128 },
        cpf: {
          type: 'string',
          format: 'password',
          maxLength: 32,
          description: 'CPF used only to unlock the PDF; never persisted.',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 3 } }),
  )
  async upload(
    @Req() r: AuthenticatedRequest,
    @Body('accountId') accountId: string,
    @Body('password') password: string | undefined,
    @Body('cpf') cpf: string | undefined,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new UnprocessableEntityException('Selecione um extrato em PDF, CSV ou XLSX.');
    requireUuid(accountId);
    const account = await this.db.forUser(
      r.identity.id,
      () => this.imports.sourceAccount(accountId),
      true,
    );
    const statement = await this.imports.extract(
      r.identity.id,
      file.buffer,
      file.originalname,
      account.institution,
      { password, cpf },
    );
    return this.db.forUser(r.identity.id, () =>
      this.imports.upload(accountId, file.buffer, file.originalname, statement),
    );
  }
  @Post('detect')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        billMonth: { type: 'string' },
        password: { type: 'string', format: 'password', maxLength: 128 },
        cpf: {
          type: 'string',
          format: 'password',
          maxLength: 32,
          description: 'CPF used only to unlock the PDF; never persisted.',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4 } }),
  )
  async detect(
    @Req() r: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Body('billMonth') billMonth: string | undefined,
    @Body('password') password: string | undefined,
    @Body('cpf') cpf: string | undefined,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new UnprocessableEntityException('Selecione um arquivo para identificar.');
    try {
      return await this.imports.detect(
        r.identity.id,
        file.buffer,
        file.originalname,
        billMonth,
        password,
        cpf,
      );
    } catch (error) {
      const reason =
        error instanceof HttpException && error.getStatus() < 500
          ? error.message.slice(0, 400)
          : 'O servidor não conseguiu identificar o arquivo. Tente enviá-lo novamente.';
      const records = await this.db
        .forUser(r.identity.id, () =>
          this.db.query(
            'INSERT INTO wallet.import_failures(actor_id,workspace_id,file_name,reason) VALUES(wallet.actor_id(),wallet.current_workspace_id(),$1,$2) RETURNING id',
            [file.originalname.slice(0, 160), reason],
          ),
        )
        .catch(() => undefined);
      if (records?.[0]?.id) response.setHeader('X-Import-Failure-Id', records[0].id);
      throw error;
    }
  }
  @Patch(':id/items/:itemId')
  @ApiOkResponse({ type: ImportBatchResourceDto })
  @ApiBody({ type: ReviewItemDto })
  async review(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Headers('if-match') version: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(ReviewItemDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.imports.review(requireUuid(id), requireUuid(itemId), input, version),
    );
  }
  @Post(':id/classifications') @ApiBody({ type: ConfirmImportDto }) async classify(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(ConfirmImportDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.imports.classify(requireUuid(id), input.version),
    );
  }
  @Post(':id/items/reviews')
  @ApiBody({ type: BulkReviewDto })
  @ApiOkResponse({ type: ImportBatchResourceDto })
  async bulkReview(@Req() r: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = await validateInput(BulkReviewDto, body);
    return this.db.forUser(r.identity.id, async () => {
      requireUuid(id);
      await this.imports.requireStatementImport(id);
      return this.imports.bulkReview(id, input);
    });
  }
  @Post(':id/month-closure')
  @ApiBody({ type: StatementClosureInputDto })
  @ApiCreatedResponse({ type: StatementClosureDto })
  async closeMonth(@Req() r: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = await validateInput(StatementClosureInputDto, body);
    return this.db.forUser(
      r.identity.id,
      () => this.imports.monthClosure(requireUuid(id), input.month, input.token, input),
      !input.token,
    );
  }
  @Post(':id/month-reopen')
  @ApiBody({ type: ConfirmImportDto })
  @ApiCreatedResponse({ type: ImportConfirmationDto })
  async reopenMonth(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(ConfirmImportDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.imports.reopenMonth(requireUuid(id), input.version),
    );
  }
  @Post(':id/confirmations')
  @ApiOkResponse({ type: ImportConfirmationDto })
  @ApiBody({ type: ConfirmImportDto })
  async confirm(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = await validateInput(ConfirmImportDto, body);
    return this.db.forUser(r.identity.id, async () => {
      requireUuid(id);
      await this.imports.requireStatementImport(id);
      return this.imports.confirm(id, input.version, key);
    });
  }
  @Post(':id/history')
  @ApiBody({ type: ConfirmImportDto })
  @ApiOkResponse({ type: ImportBatchResourceDto })
  async retainHistory(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: ConfirmImportDto,
  ) {
    const input = await validateInput(ConfirmImportDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.imports.retainHistory(requireUuid(id), input.version),
    );
  }
  @Post(':id/reviews')
  @ApiBody({ type: ConfirmImportDto })
  @ApiOkResponse({ type: ImportBatchResourceDto })
  async reopenHistory(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: ConfirmImportDto,
  ) {
    const input = await validateInput(ConfirmImportDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.imports.reopenHistory(requireUuid(id), input.version),
    );
  }
  @Post(':id/reversals') reverse(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('if-match') version: string,
  ) {
    return this.db.forUser(r.identity.id, () => this.imports.reverse(requireUuid(id), version));
  }
  @Post(':id/reprocess')
  @HttpCode(200)
  @ApiBody({ type: ReprocessImportDto })
  @ApiOkResponse({ type: ImportBatchResourceDto })
  async reprocess(@Req() r: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = await validateInput(ReprocessImportDto, body);
    return this.db.forUser(r.identity.id, async () => {
      requireUuid(id);
      await this.imports.requireStatementImport(id);
      return this.reprocessing.reprocess(id, input.version, {
        resetClassification: input.resetClassification,
      });
    });
  }
  @Post(':id/reprocess-file')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiOkResponse({ type: ImportBatchResourceDto })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'version'],
      properties: {
        file: { type: 'string', format: 'binary' },
        version: { type: 'integer', minimum: 1 },
        resetClassification: { type: 'boolean' },
        password: { type: 'string', format: 'password', maxLength: 128 },
        cpf: {
          type: 'string',
          format: 'password',
          maxLength: 32,
          description: 'CPF used only to unlock the PDF; never persisted.',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4 } }),
  )
  async reprocessFile(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body('version') version: string,
    @Body('resetClassification') resetClassification: string | undefined,
    @Body('password') password: string | undefined,
    @Body('cpf') cpf: string | undefined,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new UnprocessableEntityException('Selecione o arquivo original.');
    requireUuid(id);
    const input = await validateInput(ReprocessImportDto, {
      version: Number(version),
      ...(resetClassification === undefined
        ? {}
        : {
            resetClassification:
              resetClassification === 'true'
                ? true
                : resetClassification === 'false'
                  ? false
                  : resetClassification,
          }),
    });
    await this.db.forUser(r.identity.id, async () => {
      await this.imports.requireStatementImport(id);
      await this.reprocessing.validateSource(id, input.version, file.buffer);
    });
    const account = await this.db.forUser(
      r.identity.id,
      async () => this.imports.sourceAccount((await this.imports.get(id)).account_id),
      true,
    );
    const statement = await this.imports.extract(
      r.identity.id,
      file.buffer,
      file.originalname,
      account.institution,
      { password, cpf },
    );
    return this.db.forUser(r.identity.id, () =>
      this.reprocessing.reprocess(id, input.version, {
        source: { buffer: file.buffer, statement },
        resetClassification: input.resetClassification,
      }),
    );
  }
}
