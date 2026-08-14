import { Router } from 'express';
import authRoutes from './auth.routes.js';
import buyerRoutes from './buyer.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import healthRoutes from './health.routes.js';
import inquiryRoutes from './inquiry.routes.js';
import propertyRoutes from './property.routes.js';
import settingsRoutes from './settings.routes.js';

/**
 * API route table. Mounted at /api by app.ts.
 *
 * Feature routers are added here as each module lands. Authentication is applied
 * inside each router rather than globally, so a route that must stay public (health,
 * login) cannot accidentally inherit `protect` — and, more importantly, so a new
 * protected route cannot accidentally *miss* it by being mounted in the wrong place.
 */
const router: Router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/properties', propertyRoutes);
router.use('/buyers', buyerRoutes);
router.use('/inquiries', inquiryRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/settings', settingsRoutes);

export default router;
