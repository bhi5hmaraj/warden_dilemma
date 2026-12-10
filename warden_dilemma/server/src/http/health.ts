import { Request, Response, Express } from 'express';
import { checkStorageHealth, storageKind } from '../services/storage.service';

export function registerHealth(app: Express) {
  const handler = async (req: Request, res: Response) => {
    const storageHealthy = await checkStorageHealth();

    const health = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      storage: storageKind(),
      storageHealthy,
      persistence: storageHealthy ? 'enabled' : 'in_memory_only',
      uptime: process.uptime(),
    };

    res.status(200).json(health);
  };

  app.get('/health', handler);
  app.get('/warden_dilemma/health', handler);
}

