import { describe, expect, it, mock } from 'bun:test';

import { ActorType } from '#core/permissions/permissions.types';

import { MotdController } from './motd.controller';
import type { MotdService } from './motd.service';

const actor = {
  type: ActorType.User,
  id: '42',
  username: 'alice',
} as const;

function createController(removeMotd: ReturnType<typeof mock>) {
  const motdService = { removeMotd } as unknown as MotdService;
  return {
    motdService,
    controller: new MotdController(motdService, {} as never),
  };
}

describe('MotdController', () => {
  it('delegates removal to the service with the actor id', async () => {
    const { controller, motdService } = createController(
      mock(async () => true),
    );

    await expect(controller.removeMotd(actor, '7')).resolves.toEqual({
      removed: true,
    });
    expect(motdService.removeMotd).toHaveBeenCalledWith(7, 42n);
  });

  it('reports a missing record as 404', async () => {
    const { controller } = createController(mock(async () => false));

    await expect(controller.removeMotd(actor, '7')).rejects.toThrow(
      'MOTD not found',
    );
  });

  it('rejects non-numeric ids without touching the service', async () => {
    const { controller, motdService } = createController(
      mock(async () => true),
    );

    await expect(controller.removeMotd(actor, 'abc')).rejects.toThrow(
      'MOTD not found',
    );
    expect(motdService.removeMotd).not.toHaveBeenCalled();
  });
});
