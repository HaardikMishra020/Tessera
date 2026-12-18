import { Body, Controller, Get, Inject, Param, Post, Query, StreamableFile } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { attachmentDisposition } from '../records/lineage-file';
import {
  ReviewService,
  type ReviewApproval,
  type ReviewItemDetail,
  type ReviewItemPage,
  type ReviewItemView,
} from './review.service';
import type { PendingReviewCount } from '@tessera/db';

/** The review queue (Spec 03, R3.19 to R3.22). Every route needs `records.review`. */
@Controller('review-items')
export class ReviewController {
  constructor(@Inject(ReviewService) private readonly service: ReviewService) {}

  /** `?status=pending|approved|rejected|all` (default pending), `sourceId`, `entityType` (key), `limit`, `offset`. */
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<ReviewItemPage> {
    return this.service.list(ctx, query);
  }

  /** Pending items per source and entity type (R3.24). Declared before `:id`. */
  @Get('counts')
  counts(@Ctx() ctx: TenantContext): Promise<{ total: number; counts: PendingReviewCount[] }> {
    return this.service.counts(ctx);
  }

  @Get(':id')
  get(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<ReviewItemDetail> {
    return this.service.get(ctx, id);
  }

  /** The stored PDF, served inline so the review screen can open it at the cited page. */
  @Get(':id/document')
  async document(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<StreamableFile> {
    const file = await this.service.document(ctx, id);
    return new StreamableFile(Buffer.from(file.body), {
      type: file.contentType,
      disposition: attachmentDisposition(file.name).replace(/^attachment/, 'inline'),
      length: file.body.byteLength,
    });
  }

  /** Body `{ values? }`: the complete corrected values, or nothing to approve as extracted. */
  @Post(':id/approve')
  approve(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ReviewApproval> {
    return this.service.approve(ctx, id, body);
  }

  /** Body `{ reason? }`. */
  @Post(':id/reject')
  reject(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ReviewItemView> {
    return this.service.reject(ctx, id, body);
  }
}
