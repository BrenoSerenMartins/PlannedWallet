import { IsInt, IsString, Length, Matches, Max, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { BenefitMonthDto } from '../dto/benefit-month.dto.js';
import { ApiOkResponse, ApiCreatedResponse } from '@nestjs/swagger';
import { AccountResourceDto } from '../../../core/integration/index.js';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Put,
  Post,
  Req,
  UseGuards,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUserGuard, type AuthenticatedRequest } from '../../../core/auth/index.js';
import { DatabaseService } from '../../../core/database/index.js';
import { validateInput } from '../../../core/http/index.js';
import { requireUuid, requireVersion } from '../../../core/rest/index.js';
import { BalanceBasisService } from '../services/balance-basis.service.js';
import { AccountsService } from '../services/accounts.service.js';
import { UpdateAccountDto } from '../dto/update-account.dto.js';
import { CreateAccountDto } from '../dto/create-account.dto.js';
class CreatePocketDto {
  @ApiProperty({ type: String }) @IsString() @Length(1, 100) name!: string;
}
class PocketBalanceDto {
  @ApiProperty({ type: Number }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) amount!: number;
  @ApiProperty({ type: String }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
}
@ApiTags('Accounts')
@ApiBearerAuth()
@UseGuards(AuthenticatedUserGuard)
@Controller('v1/accounts')
export class AccountsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(BalanceBasisService) private readonly balances: BalanceBasisService,
  ) {}
  @Get() @ApiOkResponse({ type: [AccountResourceDto] }) list(@Req() request: AuthenticatedRequest) {
    return this.db.forUser(
      request.identity.id,
      async () =>
        (await this.accounts.list()).filter((a) => !['credit_card', 'investment'].includes(a.type)),
      true,
    );
  }
  @Get(':id') @ApiOkResponse({ type: AccountResourceDto }) find(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.db.forUser(r.identity.id, () => this.accounts.find(requireUuid(id)), true);
  }
  @Post(':id/pockets')
  @ApiBody({ type: CreatePocketDto })
  @ApiCreatedResponse({ type: AccountResourceDto })
  async createPocket(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = await validateInput(CreatePocketDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.accounts.createPocket(requireUuid(id), dto.name),
    );
  }
  @Put(':id/pocket-balance')
  @ApiBody({ type: PocketBalanceDto })
  @ApiOkResponse({ type: AccountResourceDto })
  async pocketBalance(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('if-match') version: string,
    @Body() body: unknown,
  ) {
    const dto = await validateInput(PocketBalanceDto, body);
    return this.db.forUser(r.identity.id, async () => {
      const account = await this.accounts.find(requireUuid(id), true);
      if (!account.parentAccountId)
        throw new UnprocessableEntityException('Escolha um cofrinho vinculado.');
      requireVersion(account.version, version);
      await this.balances.correct(
        id,
        {
          targetBalance: dto.amount,
          expectedBalance: account.balance,
          reason: 'Saldo do cofrinho no banco',
        },
        dto.date,
      );
      return this.accounts.find(id);
    });
  }
  @Post()
  @ApiCreatedResponse({ type: AccountResourceDto })
  @ApiBody({ type: CreateAccountDto })
  async create(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    const dto = await validateInput(CreateAccountDto, body);
    return this.db.forUser(r.identity.id, () => this.accounts.create(dto));
  }
  @Patch(':id/benefit-planning-month')
  @ApiBody({ type: BenefitMonthDto })
  @ApiOkResponse({ type: AccountResourceDto })
  async benefitMonth(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('if-match') version: string,
    @Body() body: unknown,
  ) {
    const dto = await validateInput(BenefitMonthDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.accounts.setBenefitMonth(requireUuid(id), dto.benefitCreditMonth, version),
    );
  }
  @Patch(':id')
  @ApiOkResponse({ type: AccountResourceDto })
  @ApiBody({ type: UpdateAccountDto })
  async update(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('if-match') version: string,
    @Body() body: unknown,
  ) {
    const dto = await validateInput(UpdateAccountDto, body);
    return this.db.forUser(r.identity.id, () =>
      this.accounts.update(requireUuid(id), dto, version),
    );
  }
}
