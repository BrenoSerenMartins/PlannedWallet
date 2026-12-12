import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
export class RecognitionSelectionDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Length(64, 64, { each: true })
  signatures!: string[];
}
class RecognitionCategoryOverrideDto {
  @ApiProperty({ type: String }) @IsString() @Length(64, 64) signature!: string;
  @ApiProperty({ type: String }) @IsUUID() categoryId!: string;
}
class RecognitionCounterpartyOverrideDto {
  @ApiProperty({ type: String }) @IsString() @Length(64, 64) signature!: string;
  @ApiProperty({ type: String }) @IsUUID() counterpartyId!: string;
}
export class RecognitionPreviewInputDto extends RecognitionSelectionDto {
  @ApiPropertyOptional({ type: [RecognitionCategoryOverrideDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((item: RecognitionCategoryOverrideDto | null) => item?.signature)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => RecognitionCategoryOverrideDto)
  categoryOverrides?: RecognitionCategoryOverrideDto[];

  @ApiPropertyOptional({ type: [RecognitionCounterpartyOverrideDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((item: RecognitionCounterpartyOverrideDto | null) => item?.signature)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => RecognitionCounterpartyOverrideDto)
  counterpartyOverrides?: RecognitionCounterpartyOverrideDto[];
}
export class RecognitionChoiceDto {
  @ApiPropertyOptional({ type: String, nullable: true }) categoryId?: string | null;
  @ApiPropertyOptional({ type: String, enum: ['income', 'expense'] }) transactionType?:
    'income' | 'expense';
  @ApiProperty({ type: String }) signature!: string;
  @ApiProperty({ type: String }) transactionId!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: Number }) amount!: number;
  @ApiProperty({ type: String }) date!: string;
  @ApiProperty({ type: String }) accountName!: string;
  @ApiProperty({ type: String }) explanation!: string;
  @ApiProperty({ type: String, nullable: true }) counterpartyName!: string | null;
  @ApiProperty({ type: String, nullable: true }) categoryName!: string | null;
  @ApiProperty({ type: String, nullable: true }) cardName!: string | null;
  @ApiProperty({ type: String, nullable: true }) billMonth!: string | null;
}
export class RecognitionQueueDto {
  @ApiProperty({ type: [RecognitionChoiceDto] }) items!: RecognitionChoiceDto[];
  @ApiProperty({ type: Number }) scanned!: number;
}
export class RecognitionPreviewDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: [RecognitionChoiceDto] }) items!: RecognitionChoiceDto[];
}
