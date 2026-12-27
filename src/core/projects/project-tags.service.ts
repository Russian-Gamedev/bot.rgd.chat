import type { EntityManager as CoreEntityManager } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import { ProjectTagEntity } from './entities/projects.entity';

@Injectable()
export class ProjectTagsService {
  constructor(
    @InjectRepository(ProjectTagEntity)
    private readonly tags: EntityRepository<ProjectTagEntity>,
  ) {}

  async list() {
    const tags = await this.tags.findAll({ orderBy: { name: 'asc' } });
    return tags.map(tagDto);
  }

  /** Самые используемые теги по всем редакциям проектов. */
  async popular(
    limit = 15,
  ): Promise<{ slug: string; name: string; count: number }[]> {
    const rows = await this.tags
      .getEntityManager()
      .execute<{ slug: string; name: string; count: number }[]>(
        `select t.slug as slug, t.name as name, count(*)::int as count
         from project_revision_tags prt
         join project_tags t on t.id = prt.tag_id
         group by t.slug, t.name
         order by count desc, t.name asc
         limit ?`,
        [limit],
        'all',
      );
    return rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      count: Number(row.count),
    }));
  }

  async ensure(
    names: string[],
    em: CoreEntityManager,
  ): Promise<ProjectTagEntity[]> {
    const values = [
      ...new Map(
        names.map((value) => {
          const name = normalizeTagName(value);
          return [createTagSlug(name), name];
        }),
      ),
    ].map(([slug, name]) => ({ slug, name }));
    if (values.length === 0) return [];

    await em.upsertMany(ProjectTagEntity, values, {
      onConflictFields: ['slug'],
      onConflictAction: 'ignore',
    });
    const stored = await em.find(ProjectTagEntity, {
      slug: { $in: values.map(({ slug }) => slug) },
    });
    const bySlug = new Map(stored.map((tag) => [tag.slug, tag]));
    return values.flatMap(({ slug }) => {
      const tag = bySlug.get(slug);
      return tag ? [tag] : [];
    });
  }
}

function tagDto({ name, slug }: ProjectTagEntity) {
  return { name, slug };
}

function normalizeTagName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function createTagSlug(name: string): string {
  const normalized = name.normalize('NFKC').toLocaleLowerCase('ru-RU');
  const base = normalized
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  const canonical = normalized.replace(/\s+/g, '-');
  if (base && base === canonical) return base.slice(0, 64);
  const hash = tagHash(normalized);
  return `${base.slice(0, 54) || 'tag'}-${hash}`;
}

function tagHash(value: string): string {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
