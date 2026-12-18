import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';

/** The review queue of AI-extracted candidate records (Spec 03, T3.4). */
@Module({
  imports: [AuthModule],
  providers: [ReviewService],
  controllers: [ReviewController],
})
export class ReviewModule {}
