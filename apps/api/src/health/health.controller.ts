import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/decorators';

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  health(): { status: 'ok'; service: string } {
    return { status: 'ok', service: '@tessera/api' };
  }
}
