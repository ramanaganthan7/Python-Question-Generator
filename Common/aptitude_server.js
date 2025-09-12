import express from "express";
import fs from "fs";
import path from "path";
import { stringify } from "csv-stringify/sync";
import dotenv from "dotenv";
import Groq from "groq-sdk";

dotenv.config();

const app = express();
const port = 3000;

app.use(express.json());

// ------------------- API Keys -------------------
const apiKeys = [
  process.env.GROQ_API_KEY_8,
  process.env.GROQ_API_KEY_9,
  process.env.GROQ_API_KEY_10,
  process.env.GROQ_API_KEY_11,
  process.env.GROQ_API_KEY_12,
  process.env.GROQ_API_KEY_13,
  process.env.GROQ_API_KEY_14,
  process.env.GROQ_API_KEY_15,
  process.env.GROQ_API_KEY_16,
].filter(Boolean);

let currentKeyIndex = 0;

// ------------------- Groq client rotation -------------------
function getGroqClient() {
  console.log(`[LOG] Using API key index: ${currentKeyIndex}`);
  return new Groq({ apiKey: apiKeys[currentKeyIndex] });
}

async function rotateGroqCall(fn, retries = 5) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      console.log(`[LOG] Attempt ${attempt + 1} for API call`);
      const client = getGroqClient();
      const result = await fn(client);
      currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
      console.log(`[LOG] API call succeeded, switching to next key: ${currentKeyIndex}`);
      return result;
    } catch (err) {
      console.warn(`[WARN] API call failed with key ${currentKeyIndex}: ${err.message}`);
      currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("All API keys failed for this request");
}

// ------------------- Helpers -------------------
function cleanJSON(text) {
  return text.replace(/```/g, "").trim();
}

function generateCSVFileName(name, level) {
  const dt = new Date();
  const dateStr = dt.toISOString().split("T")[0]; // YYYY-MM-DD
  const timeStr = dt.toTimeString().split(" ")[0].replace(/:/g, "-"); // HH-MM-SS
  const fileName = path.join("./aptitude", `${name}_${level}_${dateStr}_${timeStr}.csv`);
  console.log(`[LOG] CSV file will be created at: ${fileName}`);
  return fileName;
}

// ------------------- POST endpoint -------------------
app.post("/aptitude", async (req, res) => {
  try {
    const { name, topics, level, numQuestions } = req.body;
    console.log(`[LOG] Request received - Name: ${name}, Topics: ${topics}, Level: ${level}, NumQuestions: ${numQuestions}`);

    if (!name || !topics || !level || !numQuestions) {
      console.error("[ERROR] Missing required fields in request");
      return res.status(400).json({ error: "Missing required fields" });
    }

    // Ensure CSV folder exists
    const csvDir = path.join("./aptitude");
    if (!fs.existsSync(csvDir)) {
      fs.mkdirSync(csvDir, { recursive: true });
      console.log("[LOG] CSV directory created:", csvDir);
    }

    const csvFile = generateCSVFileName(name, level);

    // CSV header
    const header = [
      "S.No",
      "Question",
      "Options (JSON)",
      "Solution (Correct Option Number)",
      "Explanation",
    ];
    let csvRows = [];
    let serialNo = 1;

    // ------------------- Generate questions for each topic -------------------
    for (const topic of topics) {
      console.log(`[LOG] Processing topic: ${topic}`);
      let remaining = numQuestions;

      while (remaining > 0) {
        const batchSize = Math.min(5, remaining); // Always max 5 per API call
        console.log(`[LOG] Generating batch of ${batchSize} questions for topic: ${topic}`);

        const prompt = `
        Generate ${batchSize} ${level} aptitude questions for the topic: "${topic}".
        Return JSON ONLY in this format:
        [
          {
            "question": "Question text",
            "options": ["Option A", "Option B", "Option C", "Option D"],
            "solution": 2,
            "explanation": "Explain the answer"
          }
        ]
        `;

        const response = await rotateGroqCall((groq) =>
          groq.chat.completions.create({
            model: "openai/gpt-oss-120b",
            messages: [{ role: "user", content: prompt }],
            temperature: 0.7,
          })
        );

        let content = response.choices[0]?.message?.content || "[]";
        content = cleanJSON(content);
        console.log(`[LOG] Received response for topic "${topic}":`, content);

        let questions;
        try {
          questions = JSON.parse(content);
        } catch (err) {
          questions = [];
          console.error(`[ERROR] Failed to parse JSON for topic "${topic}": ${err.message}`);
        }

        for (const q of questions) {
          csvRows.push([
            serialNo++,
            q.question,
            JSON.stringify(q.options),
            q.solution,
            q.explanation,
          ]);
        }

        remaining -= batchSize;
        console.log(`[LOG] Remaining questions for topic "${topic}": ${remaining}`);
      }
    }

    // Write CSV
    const csvData = stringify(csvRows, { header: true, columns: header });
    fs.writeFileSync(csvFile, csvData);
    console.log("[LOG] CSV file written successfully:", csvFile);

    res.json({ message: "Questions generated", csvFile });
  } catch (err) {
    console.error("[ERROR] Server error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
});
