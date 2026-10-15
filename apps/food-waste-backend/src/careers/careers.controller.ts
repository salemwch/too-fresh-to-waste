import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { Public } from '../common/decorators/public.decorator';

import { CareersService } from './careers.service';
import { CareerApplicationReceivedDto } from './dto/career-application-received.dto';
import { CreateCareerApplicationDto } from './dto/create-career-application.dto';

@ApiTags('Careers')
@Controller('careers')
export class CareersController {
  constructor(private readonly careersService: CareersService) {}

  @Public()
  @Post('applications')
  @HttpCode(HttpStatus.CREATED)
  // A person applies once; five an hour per IP leaves room for a correction
  // and shuts out anyone scripting the form. @Throttle is only metadata: this
  // app registers no global guard, so ThrottlerGuard must be on the route.
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @ApiOperation({ summary: 'Submit a job application from the careers page' })
  @ApiResponse({
    status: 201,
    description: 'Application received',
    type: CareerApplicationReceivedDto,
  })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  @ApiResponse({ status: 429, description: 'Too many applications from this address' })
  async apply(@Body() dto: CreateCareerApplicationDto): Promise<CareerApplicationReceivedDto> {
    await this.careersService.apply(dto);
    return { received: true };
  }
}
