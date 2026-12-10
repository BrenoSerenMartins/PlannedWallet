import { FinancialCryptoJobs } from './financial-crypto-jobs.js';
import { Global, Module } from '@nestjs/common';
import { FinancialCryptoService } from './financial-crypto.js';

@Global()
@Module({
  providers: [FinancialCryptoService, FinancialCryptoJobs],
  exports: [FinancialCryptoService, FinancialCryptoJobs],
})
export class FinancialCryptoModule {}

export { FinancialCryptoJobs };
