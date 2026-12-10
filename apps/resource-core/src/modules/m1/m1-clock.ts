import { Injectable } from '@nestjs/common';

@Injectable()
export class M1Clock {
  now(): Date {
    return new Date();
  }
}
