import { Router } from "express";
import { askController, searchController } from "../controllers/searchController";

const router = Router();
router.post("/search", searchController);
router.post("/ask", askController);

export default router;
