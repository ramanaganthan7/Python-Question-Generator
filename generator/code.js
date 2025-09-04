import express from "express";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { pythonTopics } from "./Topics/pythonTopics.js";
import { exec } from "child_process";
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
].filter(Boolean);

let currentKeyIndex = 0;

function getGroqClient() {
  return new Groq({
    apiKey: apiKeys[currentKeyIndex],
  });
}

async function safeGroqCall(fn) {
  while (true) {
    try {
      const groq = getGroqClient();
      return await fn(groq);
    } catch (err) {
      const msg = err?.error?.error?.message || err.message || "";
      if (msg.includes("rate limit")) {
        console.warn(
          `⚠️ Rate limit on key ${currentKeyIndex + 1}. Switching key...`
        );
        currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
        continue; // continue without throwing, retry immediately with next key
      } else {
        throw err;
      }
    }
  }
}

// ------------------- Clean JSON -------------------
function cleanJSON(text) {
  return text.replace(/```json/g, "").replace(/```/g, "").trim();
}

// ------------------- Normalize Output -------------------
function normalizeOutput(str) {
  return (str || "").replace(/\r\n/g, "\n").replace(/\s+$/g, "").trim();
}

// ------------------- Run Python Code -------------------
function runPythonTest(solutionCode, testInput) {
  return new Promise((resolve, reject) => {
    const tempFile = path.join(process.cwd(), "temp_solution.py");
    fs.writeFileSync(tempFile, solutionCode);

    const child = exec(`python ${tempFile}`, (error, stdout, stderr) => {
      if (error) {
        reject(stderr || error.message);
      } else {
        resolve(normalizeOutput(stdout));
      }
      fs.unlinkSync(tempFile); // cleanup
    });

    if (testInput) {
      child.stdin.write(testInput + "\n");
    }
    child.stdin.end();
  });
}

// ------------------- Prompt Builders -------------------
function buildPrompt(topic, subtopic) {
  return `
Generate 3 Python trainee questions for the subtopic: "${subtopic}" under topic "${topic}".

For each question, return JSON in this format:
[
  {
    "level": "Easy | Medium | Hard",
    "question": "Question text",
    "expected_output": "Expected program output",
    "test_cases": [
      {
        "input": "Sample input 1",
        "output": "Expected output 1"
      },
      {
        "input": "Sample input 2",
        "output": "Expected output 2"
      }
    ],
    "hint": "A helpful hint for solving the problem",
    "solution": {
      "code": "Python solution code with correct indentation. If program needs input, use input() and print().",
      "sample_input": "Input example for program",
      "sample_output": "Exact output for that input"
    }
  }
]

Make sure:
- Every question has exactly 2 test cases.
- The Python code must use input() and print() properly.
- Indentation must be valid Python.
- Return only valid JSON (no markdown fences).
  `;
}

function buildFixPrompt(question, oldCode, testCases, testResults) {
  return `
The following Python solution failed its test cases.

Question: ${question}

Broken Code:
\`\`\`python
${oldCode}
\`\`\`

Test Cases:
${JSON.stringify(testCases, null, 2)}

Test Results:
${JSON.stringify(testResults, null, 2)}

Please provide a corrected Python solution that works with these test cases. 
Return JSON only, in this format:
{
  "code": "Corrected Python code with proper input() and print().",
  "note": "What was fixed in the solution"
}

Return only JSON, no markdown fences.
  `;
}

// ------------------- Route: Generate & Test -------------------
app.get("/generate", async (req, res) => {
  try {
    const allQuestions = [];
    const csvFileName = `questions_results_${Date.now()}.csv`;

    // ✅ Initialize CSV file with header
    const header = stringify(
  [
    {
      topic: "topic",
      subtopic: "subtopic",
      level: "level",
      question: "question",
      expected_output: "expected_output", // <-- added
      hint: "hint",
      test_case_1: "test_case_1",
      test_case_2: "test_case_2",
      solution: "solution",
      test_results: "test_results",
    },
  ],
  { header: true }
);

    fs.writeFileSync(csvFileName, header);

    for (const topicObj of pythonTopics) {
      const { topic, subtopics } = topicObj;

      for (const subtopic of subtopics) {
        const prompt = buildPrompt(topic, subtopic);

        const completion = await safeGroqCall((groq) =>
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
          let testResults = [];
          let finalSolution = q.solution?.code || "";

          if (finalSolution && q.test_cases) {
            for (const { input, output } of q.test_cases) {
              try {
                const result = await runPythonTest(finalSolution, input);
                const expected = normalizeOutput(output);
                const pass = result === expected;
                console.log(
                  `\n🔹 [${subtopic}] ${q.level}\nInput: ${input}\nExpected: ${expected}\nGot: ${result}\nResult: ${
                    pass ? "✅ PASS" : "❌ FAIL"
                  }`
                );
                testResults.push({
                  input,
                  expected,
                  got: result,
                  pass,
                });
              } catch (err) {
                testResults.push({ input, error: err.toString(), pass: false });
              }
            }
          }

          if (testResults.some((t) => !t.pass)) {
            console.log("🔄 Retrying with corrected solution...");

            const fixPrompt = buildFixPrompt(
              q.question,
              finalSolution,
              q.test_cases,
              testResults
            );

            const fixCompletion = await safeGroqCall((groq) =>
              groq.chat.completions.create({
                model: "openai/gpt-oss-120b",
                messages: [{ role: "user", content: fixPrompt }],
                temperature: 0.5,
              })
            );

            let fixContent = cleanJSON(
              fixCompletion.choices[0]?.message?.content || "{}"
            );
            let fixed;
            try {
              fixed = JSON.parse(fixContent);
              if (fixed.code) {
                finalSolution = fixed.code;

                let correctedResults = [];
                for (const { input, output } of q.test_cases) {
                  try {
                    const result = await runPythonTest(finalSolution, input);
                    const expected = normalizeOutput(output);
                    const pass = result === expected;
                    correctedResults.push({
                      input,
                      expected,
                      got: result,
                      pass,
                    });
                  } catch (err) {
                    correctedResults.push({
                      input,
                      error: err.toString(),
                      pass: false,
                    });
                  }
                }
                testResults = correctedResults;
              }
            } catch (err) {
              console.error("❌ Fix parse error:", err.message);
            }
          }

          const allPassed =
            testResults.length > 0 && testResults.every((t) => t.pass);

         const row = stringify([
            {
              topic,
              subtopic,
              level: q.level,
              question: q.question,
              expected_output: q.expected_output || "", // <-- added
              hint: q.hint,
              test_case_1: JSON.stringify(q.test_cases?.[0] || {}),
              test_case_2: JSON.stringify(q.test_cases?.[1] || {}),
              solution: finalSolution,
              test_results: allPassed ? "true" : "false",
            },
          ]);


          // ✅ Append each question immediately
          fs.appendFileSync(csvFileName, row);

          allQuestions.push({
            topic,
            subtopic,
            ...q,
            solution: { code: finalSolution },
            test_results: testResults,
          });
        }
      }
    }

    console.log(
      `✅ Questions generated, tested, corrected if needed, and saved to ${csvFileName}`
    );
    res.json({ data: allQuestions, csv: csvFileName });
  } catch (error) {
    console.error("❌ Error in /generate:", error);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// ------------------- Start Server -------------------
app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
});
