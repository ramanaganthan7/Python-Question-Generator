import express from "express";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { htmlCssTopics } from "./Topics/htmlCssTopics.js";
import fs from "fs";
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

    console.log(`🔑 Attempting with API key [${apiIndex + 1}/${apiKeys.length}]...`);

    try {
      const result = await Promise.race([
        buildRequest(groq),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("⏳ LLM request timeout")), timeoutMs)
        ),
      ]);

      apiIndex = (apiIndex + 1) % apiKeys.length;
      console.log(`✅ Success with API key → rotating to next`);
      return result;
    } catch (e) {
      console.warn(`⚠️ API key [${apiIndex + 1}] failed: ${e.message}`);
      apiIndex = (apiIndex + 1) % apiKeys.length;
      errors.push(e);
    }
  }
  throw new Error(`❌ All API keys failed → ${errors.map((e) => e.message).join(" | ")}`);
};

// ------------------- Helpers -------------------
function cleanJSON(text) {
  return text.replace(/```json/g, "").replace(/```/g, "").trim();
}

// Preserve indentation & newlines for CSV
function formatForCSV(value) {
  if (!value) return "";
  return `"${value.replace(/"/g, '""')}"`;
}

// ------------------- Prompt Builders -------------------
function buildPrompt(topic, subtopic) {
  return `
Generate 3 trainee questions for the HTML/CSS subtopic: "${subtopic}" under topic "${topic}".

For each question, return JSON in this format:
[
  {
    "question": "Question text",
    "code_snippet": "<html>...</html>",
    "expected_output": "Describe what the browser will show",
    "hint": "Helpful hint",
    "solution": "Correct HTML/CSS code solution"
  }
]

Make sure:
- Include valid HTML and CSS.
- Keep beginner-friendly difficulty.
- Return only valid JSON (no markdown).`;
}

function buildDetailsPrompt(topic, subtopic) {
  return `
Generate details for the HTML/CSS subtopic: "${subtopic}" under topic "${topic}".
Return JSON with fields:
{
  "description": "short description (2-3 sentences)",
  "question": "one example question",
  "code_snippet": "<html>...</html>",
  "expected_output": "what the user sees",
  "solution": "HTML/CSS code solution",
  "explanation": "2-3 line explanation of the solution",
  "note": "a useful note for '${subtopic}'"
}

Return only valid JSON.`;
}

// ------------------- Route: Generate Questions -------------------
app.get("/generate", async (req, res) => {
  try {
    const allQuestions = [];
    const csvFileName = `./HtmlCss/htmlcss_questions_${Date.now()}.csv`;

    const header = stringify(
      [
        {
          topic: "topic",
          subtopic: "subtopic",
          question: "question",
          code_snippet: "code_snippet",
          expected_output: "expected_output",
          hint: "hint",
          solution: "solution",
        },
      ],
      { header: true }
    );
    fs.writeFileSync(csvFileName, header);

    for (const { topic, subtopics } of htmlCssTopics) {
      for (const subtopic of subtopics) {
        try {
          console.log(`🚀 Generating Qs for: ${topic} -> ${subtopic}`);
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
            console.error(`❌ JSON parse error for ${subtopic}: ${err.message}`);
            parsed = [];
          }

          for (const q of parsed) {
            const row = stringify(
              [
                {
                  topic,
                  subtopic,
                  question: q.question || "",
                  code_snippet: formatForCSV(q.code_snippet || ""),
                  expected_output: q.expected_output || "",
                  hint: q.hint || "",
                  solution: formatForCSV(q.solution || ""),
                },
              ],
              { quoted: true }
            );

            fs.appendFileSync(csvFileName, row);
            allQuestions.push({ topic, subtopic, ...q });
            console.log(`✅ Saved question for ${topic} -> ${subtopic}`);
          }
        } catch (err) {
          console.error(`❌ Error in subtopic "${subtopic}":`, err.message);
          continue;
        }
      }
    }

    console.log(`🎉 All questions saved to ${csvFileName}`);
    res.json({ data: allQuestions, csv: csvFileName });
  } catch (error) {
    console.error("❌ Error in /generate-htmlcss:", error);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// ------------------- Route: Generate Subtopic Details -------------------
app.post("/generate-subtopic-details", async (req, res) => {
  const csvPath = `./HtmlCss/htmlcss_description_${Date.now()}.csv`;
  const allData = [];

  for (const { topic, subtopics } of htmlCssTopics) {
    for (const subtopic of subtopics) {
      try {
        console.log(`🚀 Processing details: ${topic} -> ${subtopic}`);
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
          console.error(`❌ JSON parse error in details for ${subtopic}: ${err.message}`);
          continue;
        }

        const row = {
          topic,
          subtopic,
          description: parsed.description || "",
          question: parsed.question || "",
          code_snippet: parsed.code_snippet || "",
          expected_output: parsed.expected_output || "",
          solution: parsed.solution || "",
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
            "code_snippet",
            "expected_output",
            "solution",
            "explanation",
            "note",
          ],
          quoted: true,
        });
        fs.appendFileSync(csvPath, csvRow);

        console.log(`✅ Saved details for ${topic} -> ${subtopic}`);
      } catch (err) {
        console.error(`❌ Failed for ${subtopic}:`, err.message);
      }
    }
  }

  console.log(`🎉 Descriptions saved to ${csvPath}`);
  res.json({ message: "Generation completed", data: allData });
});

app.listen(port, () => {
  console.log(`🚀 HTML+CSS Server running at http://localhost:${port}`);
});
