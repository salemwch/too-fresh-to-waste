import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { Public } from '../common/decorators/public.decorator';

import { HeroWallResponseDto } from './dto/hero-wall.dto';
import { HeroWallService } from './services/hero-wall.service';

/**
 * The public Heroes Wall.
 *
 * Its own controller on purpose: `PublicController` documents that it returns
 * counts, never rows about people. The wall does return people - only those
 * who opted in, and only their rank, first name and last initial, photo (when
 * they also switched it on), shop city, bags, CO2 and the date they joined -
 * so it lives beside the consent data instead of weakening that contract.
 */
@ApiTags('Heroes')
@Controller('heroes')
export class HeroWallController {
  constructor(private readonly heroWallService: HeroWallService) {}

  @Public()
  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Public Heroes Wall',
    description:
      'The top 100 people who chose to appear, by bags saved, and how many there are in total. ' +
      'No ids or contact details. Cached for five minutes as one entry for every visitor; ' +
      'a consent change clears it.',
  })
  @ApiResponse({ status: 200, description: 'Heroes retrieved', type: HeroWallResponseDto })
  async getHeroes(): Promise<HeroWallResponseDto> {
    const data = await this.heroWallService.getWall();
    return { message: 'Heroes retrieved successfully', data };
  }
}
