import express from "express";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { sqlTopics } from "./Topics/sqlTopics.js"; // <-- your SQL topics file
import fs from "fs";
import path from "path";
import { stringify } from "csv-stringify/sync";

dotenv.config();

const app = express();
const port = 3000;

app.use(express.json());

// ------------------- API Key Rotation -------------------
const apiKeys = [
  process.env.GROQ_API_KEY,
  process.env.GROQ_API_KEY_2,
  process.env.GROQ_API_KEY_3,
  process.env.GROQ_API_KEY_4,
  process.env.GROQ_API_KEY_5,
  process.env.GROQ_API_KEY_6,
  process.env.GROQ_API_KEY_7,
  process.env.GROQ_API_KEY_8,
].filter(Boolean);

let apiIndex = 0;

const rotateApiCall = async (buildRequest, { timeoutMs = 60000 } = {}) => {
  const errors = [];
  for (let i = 0; i < apiKeys.length; i++) {
    const key = apiKeys[apiIndex];
    const groq = new Groq({ apiKey: key });

    console.log(`🔑 Using API key [${apiIndex + 1}/${apiKeys.length}]...`);

    try {
      const result = await Promise.race([
        buildRequest(groq),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("⏳ LLM request timeout")), timeoutMs)
        ),
      ]);

      apiIndex = (apiIndex + 1) % apiKeys.length;
      console.log(`✅ Success with API key → switching for next call.`);
      return result;
    } catch (e) {
      console.warn(`⚠️ API key [${apiIndex + 1}] failed: ${e.message}`);
      apiIndex = (apiIndex + 1) % apiKeys.length;
      errors.push(e);
    }
  }
  throw new Error(
    `❌ All API keys failed. Errors: ${errors.map((e) => e.message).join(" | ")}`
  );
};

// ------------------- Helpers -------------------
function cleanJSON(text) {
  return text.replace(/```json/g, "").replace(/```/g, "").trim();
}

// ------------------- Prompt Builders -------------------
function buildPrompt(topic, subtopic) {
  return `
Generate 3 trainee SQL questions for the subtopic: "${subtopic}" under topic "${topic}".

For each question, return JSON in this format:
[
  {
    "question": "Question text",
    "tables": [
      {
        "name": "TableName",
        "columns": ["col1", "col2", "col3"],
        "rows": [
          { "col1": "val1", "col2": "val2", "col3": "val3" },
          { "col1": "val4", "col2": "val5", "col3": "val6" }
        ]
      }
    ],
    "hint": "Helpful hint",
    "solution_query": "Correct SQL query"
  }
]

Make sure:
- Every question has at least 1 table with sample rows (minimum 3).
- Use JSON format for tables and rows (no CREATE TABLE/INSERT text).
- If multiple tables are required, include them inside the "tables" array.
- Return only valid JSON (no markdown).`;
}

function buildDetailsPrompt(topic, subtopic) {
  return `
Generate details for the SQL subtopic: "${subtopic}" under topic "${topic}".
Return JSON with fields:
{
  "description": "short description (2-3 sentences)",
  "question": "one example question",
  "tables": [
    {
      "name": "TableName",
      "columns": ["col1", "col2", "col3"],
      "rows": [
        { "col1": "val1", "col2": "val2", "col3": "val3" },
        { "col1": "val4", "col2": "val5", "col3": "val6" }
      ]
    }
  ],
  "solution_query": "SQL query solution",
  "explanation": "explain the solution in 2-3 lines",
  "note": "a useful note for '${subtopic}'"
}

Make sure tables are in JSON format, with proper rows.
Return only valid JSON.`;
}

// ------------------- Route: Generate Questions -------------------

app.get("/generate", async (req, res) => {
  try {
    const allQuestions = [];
    const csvFileName = `./SQL/sql_questions_${Date.now()}.csv`;

    // ✅ Initialize CSV file with header
    const header = stringify(
      [
        {
          topic: "topic",
          subtopic: "subtopic",
          question: "question",
          tables: "tables (JSON)",
          hint: "hint",
          solution_query: "solution_query",
        },
      ],
      { header: true }
    );

    fs.writeFileSync(csvFileName, header);

    for (const topicObj of sqlTopics) {
      const { topic, subtopics } = topicObj;

      for (const subtopic of subtopics) {
        try {
          const prompt = buildPrompt(topic, subtopic);
          const completion = await rotateApiCall((groq) =>
            groq.chat.completions.create({
              model: "openai/gpt-oss-120b",
              messages: [{ role: "user", content: prompt }],
              temperature: 0.7,
            })
          );

          let content = completion.choices[0]?.message?.content || "[]";
          content = cleanJSON(content);

          let parsed;
          try {
            parsed = JSON.parse(content);
          } catch (err) {
            console.error("❌ JSON parse error:", err.message);
            parsed = [{ error: "Invalid JSON response" }];
          }

          for (const q of parsed) {
            const row = stringify(
              [
                {
                  topic,
                  subtopic,
                  question: q.question || "",
                  tables: JSON.stringify(q.tables || []),
                  hint: q.hint || "",
                  solution_query: q.solution_query || "",
                },
              ]
            );

            fs.appendFileSync(csvFileName, row);
            allQuestions.push({ topic, subtopic, ...q });
            console.log(`Questions done for topic ${topic} and subtopic ${subtopic}`)
          }
        } catch (err) {
          console.error(`❌ Error in subtopic "${subtopic}":`, err.message);
          continue;
        }
      }
    }
    console.log(`✅ Questions generated and saved to ${csvFileName}`);
    res.json({ data: allQuestions, csv: csvFileName });
  } catch (error) {
    console.error("❌ Error in /generate:", error);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// ------------------- Route: Generate Subtopic Details -------------------
app.post("/generate-subtopic-details", async (req, res) => {
  const csvPath = `./SQL/sql_description_${Date.now()}.csv`;
  const allData = [];

  for (const { topic, subtopics } of sqlTopics) {
    for (const subtopic of subtopics) {
      try {
        console.log(`\n🚀 Processing: ${topic} -> ${subtopic}`);
        const prompt = buildDetailsPrompt(topic, subtopic);

        const response = await rotateApiCall((groq) =>
          groq.chat.completions.create({
            model: "openai/gpt-oss-120b",
            messages: [{ role: "user", content: prompt }],
            temperature: 0.7,
          })
        );

        let raw = response.choices[0]?.message?.content || "{}";
        raw = cleanJSON(raw);

        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          console.error("❌ JSON parse error:", err.message);
          continue;
        }

        const row = {
          topic,
          subtopic,
          description: parsed.description || "",
          question: parsed.question || "",
          tables: JSON.stringify(parsed.tables || []),
          solution_query: parsed.solution_query || "",
          explanation: parsed.explanation || "",
          note: parsed.note || "",
        };

        allData.push(row);

        const csvRow = stringify([row], {
          header: !fs.existsSync(csvPath),
          columns: [
            "topic",
            "subtopic",
            "description",
            "question",
            "tables",
            "solution_query",
            "explanation",
            "note",
          ],
        });
        fs.appendFileSync(csvPath, csvRow);

        console.log(`✅ Done: ${topic} -> ${subtopic}`);
      } catch (err) {
        console.error(`❌ Failed for ${subtopic}:`, err.message);
      }
    }
  }

  console.log(`✅ Descriptions generated and saved to ${csvPath}`);
  res.json({ message: "Generation completed", data: allData });
});

app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
});
