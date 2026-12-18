import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { AssistantService, type ProposalSummary, type ProposalView } from './assistant.service';
import { ProposalReviewService } from './proposal-review.service';

/** The configuration assistant's proposals and their approval queue (Spec 06, section 5.3). */
@Controller('assistant/proposals')
export class AssistantController {
  constructor(
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(ProposalReviewService) private readonly review: ProposalReviewService,
  ) {}

  /** `{ kind, instruction, sourceId?, entityType? }`; `ai.generate` (and `sources.manage` for a mapping). */
  @Post()
  generate(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<ProposalView> {
    return this.assistant.generate(ctx, body);
  }

  /** The queue, newest first; `?status=` and `?kind=` filter it. `ai.generate` or `ai.approve`. */
  @Get()
  list(@Ctx() ctx: TenantContext, @Query() query: unknown): Promise<ProposalSummary[]> {
    return this.assistant.list(ctx, query);
  }

  /** One proposal with its validation and preview data. `ai.generate` or `ai.approve`. */
  @Get(':id')
  get(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<ProposalView> {
    return this.assistant.get(ctx, id);
  }

  /** `{ proposal }` in the stored form; `ai.approve`; a proposed or invalid proposal (R6.15). */
  @Put(':id')
  edit(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProposalView> {
    return this.review.edit(ctx, id, body);
  }

  /** `ai.approve`; a proposed proposal becomes drafts in one transaction (R6.16). */
  @Post(':id/approve')
  @HttpCode(200)
  approve(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<ProposalView> {
    return this.review.approve(ctx, id);
  }

  /** `{ reason? }`; `ai.approve`; a proposed or invalid proposal (R6.17). */
  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProposalView> {
    return this.review.reject(ctx, id, body);
  }
}
