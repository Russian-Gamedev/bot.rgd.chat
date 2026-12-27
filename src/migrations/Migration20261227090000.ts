import { Migration } from '@mikro-orm/migrations';

export class Migration20261227090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "users" add column "discord_deleted" boolean not null default false;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "users" drop column "discord_deleted";`);
  }
}
