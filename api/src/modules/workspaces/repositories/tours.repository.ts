import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';

@Injectable()
export class ToursRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  list() {
    return this.db.query<{ tourId: string; outcome: 'completed' | 'skipped' }>(
      'SELECT tour_id AS "tourId",outcome FROM wallet.user_tour_progress ORDER BY recorded_at,tour_id',
    );
  }

  async record(tourIds: string[], outcome: 'completed' | 'skipped') {
    await this.db.query(
      `INSERT INTO wallet.user_tour_progress(tour_id,outcome)
       SELECT tour_id,$2 FROM unnest($1::text[]) AS ids(tour_id)
       ON CONFLICT (user_id,tour_id) DO NOTHING`,
      [tourIds, outcome],
    );
    return this.list();
  }
}
