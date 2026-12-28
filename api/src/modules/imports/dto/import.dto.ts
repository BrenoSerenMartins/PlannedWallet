import {
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  IsUUID,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
export class StatementClosureInputDto {
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() fullMonthConfirmed?: boolean;
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Length(10, 10)
  coverageStart?: string;
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Length(10, 10)
  coverageEnd?: string;
  @ApiProperty({ type: String }) @IsString() @Length(7, 7) month!: string;
  @ApiPropertyOptional({ type: String }) @IsOptional() @IsString() @Length(64, 64) token?: string;
}
export class ReviewItemDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Length(1, 36)
  pocketReferenceKey?: string;
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  pocketReferenceCovered?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsUUID() pocketId?:
    string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsUUID() cardId?:
    string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(7, 7)
  cardBillMonth?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsUUID() counterpartyId?:
    string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  counterpartyName?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() rememberCategory?: boolean;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() rememberCounterparty?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsUUID() refundOfId?:
    string | null;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() confirmNew?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsUUID()
  linkedTransactionId?: string | null;
  @ApiProperty({ type: Boolean }) @IsBoolean() selected!: boolean;
  @ApiProperty({ type: String })
  @IsIn(['income', 'expense', 'transfer', 'unclassified'])
  transactionType!: 'income' | 'expense' | 'transfer' | 'unclassified';
  @ApiPropertyOptional({ type: String }) @IsOptional() @IsUUID() categoryId?: string | null;
}
export class ConfirmImportDto {
  @ApiProperty({ type: Number }) @IsInt() @Min(1) version!: number;
}

export class ReprocessImportDto extends ConfirmImportDto {
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() resetClassification?: boolean;
}

export class BulkReviewDto extends ConfirmImportDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  itemIds!: string[];
  @ApiProperty({ enum: ['selection', 'category'] }) @IsIn(['selection', 'category']) action!:
    'selection' | 'category';
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() selected?: boolean;
  @ApiPropertyOptional({ type: String }) @IsOptional() @IsUUID() categoryId?: string;
}
