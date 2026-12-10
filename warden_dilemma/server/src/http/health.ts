import { Request, Response, Express } from 'express';
import { checkRedisHealth, storageKind } from '../services/redis.service';

export function registerHealth(app: Express) {
  const handler = async (req: Request, res: Response) => {
    const redisHealthy = await checkRedisHealth();

    const health = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      storage: storageKind(),
      storageHealthy: redisHealthy,
      persistence: redisHealthy ? 'enabled' : 'in_memory_only',
      uptime: process.uptime(),
    };

    res.status(200).json(health);
  };

  app.get('/health', handler);
  app.get('/warden_dilemma/health', handler);
}

