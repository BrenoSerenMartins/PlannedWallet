import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Matches,
} from 'class-validator';
export class TourProgressDto {
  @ApiProperty({ type: String }) tourId!: string;
  @ApiProperty({ enum: ['completed', 'skipped'] }) outcome!: 'completed' | 'skipped';
}
export class RecordToursDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @Matches(/^[a-z][a-z0-9-]{0,63}$/, { each: true })
  tourIds!: string[];
  @ApiProperty({ enum: ['completed', 'skipped'] })
  @IsIn(['completed', 'skipped'])
  outcome!: 'completed' | 'skipped';
}
export class CompleteWorkspaceOnboardingDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  @Matches(/\S/)
  name?: string;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @IsBoolean() encrypted?: boolean;
  @ApiPropertyOptional({ enum: ['completed', 'skipped'] })
  @IsOptional()
  @IsIn(['completed', 'skipped'])
  tourOutcome?: 'completed' | 'skipped';
}
export class WorkspacePrivacyDto {
  @ApiProperty({ type: Boolean }) @IsBoolean() encrypted!: boolean;
}
export class CreateWorkspaceDto {
  @ApiProperty({ type: String }) @IsString() @Length(1, 80) @Matches(/\S/) name!: string;
  @ApiProperty({ type: String }) @IsString() @MaxLength(240) description!: string;
  @ApiProperty({ type: String, enum: ['emerald', 'blue', 'violet', 'amber', 'rose'] })
  @IsIn(['emerald', 'blue', 'violet', 'amber', 'rose'])
  color!: string;
}
export class WorkspaceResourceDto {
  @ApiPropertyOptional({ type: Boolean }) onboardingPending?: boolean;
  @ApiProperty({ enum: ['owner', 'editor', 'reader'] }) role?: 'owner' | 'editor' | 'reader';
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: String }) color!: string;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
}

export class TrashedWorkspaceResourceDto extends WorkspaceResourceDto {
  @ApiProperty({ type: String }) deletedAt!: string;
  @ApiProperty({ type: String }) deleteAfter!: string;
}
