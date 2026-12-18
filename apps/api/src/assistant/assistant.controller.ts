import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { AssistantService, type ProposalSummary, type ProposalView } from './assistant.service';

/** The configuration assistant's proposals (Spec 06, section 5.3). Approval routes are T6.5. */
@Controller('assistant/proposals')
export class AssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  /** `{ kind, instruction, sourceId?, entityType? }`; `ai.generate` (and `sources.manage` for a mapping). */
  @Post()
  generate(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<ProposalView> {
    return this.assistant.generate(ctx, body);
  }

  /** The queue, newest first; `?status=` and `?kind=` filter it. */
  @Get()
  list(@Ctx() ctx: TenantContext, @Query() query: unknown): Promise<ProposalSummary[]> {
    return this.assistant.list(ctx, query);
  }

  @Get(':id')
  get(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<ProposalView> {
    return this.assistant.get(ctx, id);
  }
}
