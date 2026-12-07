import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import healthRouter from "./routes/health";
import uploadRouter from "./routes/upload";
import documentsRouter from "./routes/documents";
import searchRouter from "./routes/search";
import evaluationRouter from "./routes/evaluation";
import feedbackRouter from "./routes/feedback";
import benchmarkRouter from "./routes/benchmark";
import studyRouter from "./routes/study";
import { failInterruptedStudies } from "./services/studyService";


dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.use("/api", healthRouter);
app.use("/api", uploadRouter);
app.use("/api", documentsRouter);
app.use("/api", searchRouter);
app.use("/api", evaluationRouter);
app.use("/api", feedbackRouter);
app.use("/api", benchmarkRouter);
app.use("/api", studyRouter);

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  // A study runs inside this process, so one still marked running was cut off by a restart
  failInterruptedStudies();
});