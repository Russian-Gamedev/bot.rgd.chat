import { Migration } from '@mikro-orm/migrations';

export class Migration20261210000000 extends Migration {
  async up(): Promise<void> {
    this.addSql(
      `alter table "users" add column "profile_public" boolean not null default true;`,
    );
  }

  async down(): Promise<void> {
    this.addSql(`alter table "users" drop column if exists "profile_public";`);
  }
}
