import { describe, expect, it } from 'bun:test';
import { IsNumber, IsString } from 'class-validator';

import { parseDto } from './dto';

class SampleDto {
  @IsString()
  name: string;

  @IsNumber()
  count: number;
}

describe('parseDto', () => {
  it('returns a validated instance for matching data', () => {
    expect(parseDto(SampleDto, { name: 'a', count: 1 })).toEqual({
      name: 'a',
      count: 1,
    });
  });

  it('returns null for primitives, null and arrays', () => {
    expect(parseDto(SampleDto, null)).toBeNull();
    expect(parseDto(SampleDto, 'x')).toBeNull();
    expect(parseDto(SampleDto, [])).toBeNull();
    expect(parseDto(SampleDto, [{ name: 'a', count: 1 }])).toBeNull();
  });

  it('returns null when validation fails', () => {
    expect(parseDto(SampleDto, { name: 'a' })).toBeNull();
    expect(parseDto(SampleDto, { name: 'a', count: 'x' })).toBeNull();
    expect(parseDto(SampleDto, { count: 1 })).toBeNull();
  });

  it('strips unknown properties', () => {
    expect(parseDto(SampleDto, { name: 'a', count: 1, extra: true })).toEqual({
      name: 'a',
      count: 1,
    });
  });
});
