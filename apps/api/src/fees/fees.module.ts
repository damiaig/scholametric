import { Module } from "@nestjs/common";
import { FeesController } from "./fees.controller";
import { FeesService } from "./fees.service";
import { FeesReportsService } from "./fees-reports.service";

// v0.10 step 3c — MeModule needs FeesService for the parent-facing
// payment-notice routes (POST/GET /me/children/:id/fees/payment-notices),
// the same way it already imports GradesModule/ExamsModule/etc.
@Module({
  controllers: [FeesController],
  providers: [FeesService, FeesReportsService],
  exports: [FeesService],
})
export class FeesModule {}
