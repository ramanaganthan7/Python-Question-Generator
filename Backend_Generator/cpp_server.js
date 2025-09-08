import express from "express";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { exec } from "child_process";
import fs from "fs";
import path from "path";
import { stringify } from "csv-stringify/sync";
import { cppTopics } from "./Topics/cppTopics.js";

dotenv.config();

const app = express();
const port = 3000;

app.use(express.json());

// ------------------- API Key Rotation -------------------
const apiKeys = [
//   process.env.GROQ_API_KEY,
//   process.env.GROQ_API_KEY_2,
//   process.env.GROQ_API_KEY_3,
//   process.env.GROQ_API_KEY_4,
//   process.env.GROQ_API_KEY_5,
  process.env.GROQ_API_KEY_6,
  process.env.GROQ_API_KEY_7,


].filter(Boolean);

let currentKeyIndex = 0;

function getGroqClient() {
  return new Groq({
    apiKey: apiKeys[currentKeyIndex],
  });
}

async function safeGroqCall(fn) {
  let attempts = 0;
  const maxAttempts = apiKeys.length * 3; // retry each key up to 3 times

  while (attempts < maxAttempts) {
    try {
      const groq = getGroqClient();
      return await fn(groq); // ✅ success
    } catch (err) {
      const msg =
        err?.error?.error?.message ||
        err?.response?.data?.error?.message ||
        err.message ||
        "";

      console.warn(`❌ API error with key ${currentKeyIndex + 1}: ${msg}`);

      // rotate key on failure
      currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
      attempts++;

      console.log(
        `🔄 Switching to key ${currentKeyIndex + 1} (Attempt ${attempts}/${maxAttempts})...`
      );

      // small delay before retry
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  console.error("❌ All API keys failed for this request");
  return null; // instead of throwing, allow subtopic loop to continue
}

// ------------------- Clean JSON -------------------
function cleanJSON(text) {
  return text.replace(/```json/g, "").replace(/```/g, "").trim();
}

// ------------------- Normalize Output -------------------
function normalizeOutput(str) {
  return (str || "").replace(/\r\n/g, "\n").replace(/\s+$/g, "").trim();
}

// ------------------- Run C++ Code -------------------
function runCppTest(solutionCode, testInput) {
  return new Promise((resolve, reject) => {
    const tempCppFile = path.join(process.cwd(), "temp_solution.cpp");
    const tempExeFile = path.join(process.cwd(), "temp_solution.exe"); // Windows (Linux: ./a.out)

    console.log("\n🛠️ [runCppTest] Starting C++ test execution...");
    console.log("   📄 Writing solution to temp_solution.cpp");

    try {
    fs.writeFileSync(tempCppFile, solutionCode.replace(/\\n/g, "\n"));

    } catch (err) {
      console.error("   ❌ Failed to write temp_solution.cpp:", err.message);
      return reject(`File write failed: ${err.message}`);
    }

    console.log("   ⚙️ Compiling with g++...");
    const gppPath = "C:\\Users\\raman\\Documents\\mingw64\\bin\\g++.exe";

    exec(`${gppPath} "${tempCppFile}" -o "${tempExeFile}"`, (compileErr) => {
      if (compileErr) {
        console.error("   ❌ Compilation failed:", compileErr.message);
        try { fs.unlinkSync(tempCppFile); } catch {}
        return reject(`Compilation failed: ${compileErr.message}`);
      }

      console.log("   ✅ Compilation successful.");
      console.log(`   ▶️ Running executable ${tempExeFile}...`);

      const child = exec(`"${tempExeFile}"`, (error, stdout, stderr) => {
        console.log("   ⏹️ Execution finished, cleaning up files...");

        try {
          fs.unlinkSync(tempCppFile);
          fs.unlinkSync(tempExeFile);
        } catch (cleanupErr) {
          console.warn("   ⚠️ Cleanup warning:", cleanupErr.message);
        }

        if (error) {
          console.error("   ❌ Runtime error:", stderr || error.message);
          return reject(stderr || error.message);
        }

        console.log("   ✅ Execution successful, output captured.");
        resolve(normalizeOutput(stdout));
      });

      if (testInput) {
        console.log(`   ⌨️ Providing input to program: "${testInput}"`);
        child.stdin.write(testInput + "\n");
      }
      child.stdin.end();
    });
  });
}


// ------------------- Prompt Builders -------------------
function buildPrompt(topic, subtopic) {
  return `
Generate 3 C++ trainee questions for the subtopic: "${subtopic}" under topic "${topic}".

For each question, return JSON in this format:
[
  {
    "level": "Easy | Medium | Hard",
    "question": "Question text",
    "expected_output": "Expected program output",
    "test_cases": [
      { "input": "Sample input 1", "output": "Expected output 1" },
      { "input": "Sample input 2", "output": "Expected output 2" }
    ],
    "hint": "Helpful hint",
    "solution": {
      "code": "C++ program using #include <iostream> and main(). If program needs input, use std::cin and std::cout.",
      "sample_input": "Input example",
      "sample_output": "Exact output"
    }
  }
]

Make sure:
- Each question has exactly 2 test cases.
- Code compiles and runs with g++.
- Use std::cin for input and std::cout for output.
- Only valid JSON (no markdown fences).
  `;
}


function buildFixPrompt(question, oldCode, testCases, testResults) {
  return `
The following C++ solution failed its test cases.

Question: ${question}

Broken Code:
\`\`\`cpp
${oldCode.replace(/\\n/g, "\n")}
\`\`\`

Test Cases:
${JSON.stringify(testCases, null, 2)}

Test Results:
${JSON.stringify(testResults, null, 2)}

Please provide a corrected C++ program that works with these test cases.
Requirements:
- Use std::cin and std::cout for input/output.
- Handle both single-line (//) and multi-line (/* ... */) comments.
- Preserve all original newlines, even inside multi-line comments.
- Do not remove or merge non-comment characters.
Return JSON only in this format:
{
  "code": "Corrected C++ program.",
  "note": "What was fixed in the solution"
}
Return only JSON, no markdown fences.
  `;
}

// ------------------- Route: Generate & Test -------------------
app.get("/generate", async (req, res) => {
  try {
    const allQuestions = [];
    const csvFileName = `./CPP/CPP_questions_results_${Date.now()}.csv`;

    // ✅ Initialize CSV file with header
    const header = stringify(
      [
        {
          topic: "topic",
          subtopic: "subtopic",
          level: "level",
          question: "question",
          expected_output: "expected_output",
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

    // ------------------- API switch logic with round-robin -------------------
    let apiIndex = 0; // global pointer for round-robin

    const rotateApiCall = async (buildRequest, { timeoutMs = 60000 } = {}) => {
      const errors = [];
      for (let i = 0; i < apiKeys.length; i++) {
        const key = apiKeys[apiIndex];
        const groq = new Groq({ apiKey: key });

        console.log(`\n🔑 Attempting with API key [${apiIndex + 1}/${apiKeys.length}]...`);

        try {
          const result = await Promise.race([
            buildRequest(groq),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("⏳ LLM request timeout")), timeoutMs)
            ),
          ]);

          // move pointer to next key for next call
          apiIndex = (apiIndex + 1) % apiKeys.length;
          console.log(
            `✅ API key succeeded [Next will use index ${apiIndex + 1}/${apiKeys.length}]`
          );
          return result;
        } catch (e) {
          console.warn(`⚠️ API key [${apiIndex + 1}/${apiKeys.length}] failed: ${e.message}`);

          // move to next key
          apiIndex = (apiIndex + 1) % apiKeys.length;
          console.log(`➡️ Switching to API key [${apiIndex + 1}/${apiKeys.length}]...`);

          errors.push(e);
        }
      }

      throw new Error(
        `❌ All API keys failed. Errors: ${errors.map((e) => e.message).join(" | ")}`
      );
    };
    // ------------------- end API switch logic -------------------

    for (const topicObj of cppTopics) {
      const { topic, subtopics } = topicObj;

      console.log(`\n📚 Processing Topic: ${topic}`);

      for (const subtopic of subtopics) {
        console.log(`   🔎 Subtopic: ${subtopic}`);

        try {
          const prompt = buildPrompt(topic, subtopic);

          console.log("   ✍️ Sending prompt to LLM...");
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
            console.log(`   📥 Parsed ${parsed.length} question(s) from LLM response.`);
          } catch (err) {
            console.error("   ❌ JSON parse error:", err.message);
            parsed = [{ error: "Invalid JSON response" }];
          }

          for (const q of parsed) {
            let testResults = [];
            let finalSolution = q.solution?.code || "";

            console.log(`\n📝 Question: ${q.question}`);
            console.log(`   Level: ${q.level}`);
            console.log(`   Initial solution length: ${finalSolution.length}`);

            if (finalSolution && q.test_cases) {
              console.log("   ▶️ Running tests on initial solution...");
              for (const { input, output } of q.test_cases) {
                try {
                  console.log(`   🔹 Executing test → Input: ${input}`);
                  const raw = await runCppTest(finalSolution, input);
                  const result = normalizeOutput(raw);
                  const expected = normalizeOutput(output);
                  const pass = result === expected;

                  console.log(
                    `      ↳ Expected: ${expected}, Got: ${result} → ${
                      pass ? "✅ PASS" : "❌ FAIL"
                    }`
                  );
                  testResults.push({ input, expected, got: result, pass });
                } catch (err) {
                  console.error(`      ❌ Test execution error for input "${input}":`, err.message);
                  testResults.push({ input, error: err.toString(), pass: false });
                }
              }
            }

            // ------------------- Retry Logic -------------------
            if (testResults.some((t) => !t.pass) && q.test_cases?.length) {
              let retries = 0;
              const maxRetries = 5;

              // hash to detect duplicate code
              const hash = (s) =>
                [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0);

              let lastCodeHash = finalSolution ? hash(finalSolution) : null;

              while (retries < maxRetries && testResults.some((t) => !t.pass)) {
                retries++;
                console.log(`\n   🔄 Retry [${retries}/${maxRetries}] for "${q.level}"`);

                const fixPrompt = buildFixPrompt(
                  q.question,
                  finalSolution,
                  q.test_cases,
                  testResults
                );

                console.log("   ✍️ Sending fix prompt to LLM...");
                const fixCompletion = await rotateApiCall((groq) =>
                  groq.chat.completions.create({
                    model: "openai/gpt-oss-120b",
                    messages: [{ role: "user", content: fixPrompt }],
                    temperature: 0.7,
                  })
                );

                let fixContent = cleanJSON(
                  fixCompletion.choices[0]?.message?.content || "{}"
                );

                let fixed;
                try {
                  fixed = JSON.parse(fixContent);
                } catch (err) {
                  console.error("   ❌ Fix JSON parse error:", err.message);
                  continue;
                }

                if (!fixed?.code) {
                  console.warn("   ⚠️ Fix response missing code; retrying...");
                  continue;
                }

                const currentHash = hash(fixed.code);
                if (lastCodeHash !== null && currentHash === lastCodeHash) {
                  console.warn("   ⚠️ Identical code returned; stopping retries.");
                  break;
                }

                lastCodeHash = currentHash;
                finalSolution = fixed.code;

                console.log("   ▶️ Re-testing corrected solution...");
                const correctedResults = [];
                for (const { input, output } of q.test_cases) {
                  try {
                    const raw = await runCppTest(finalSolution, input);
                    const result = normalizeOutput(raw);
                    const expected = normalizeOutput(output);
                    const pass = result === expected;

                    console.log(
                      `      ↳ Input: ${input}, Expected: ${expected}, Got: ${result} → ${
                        pass ? "✅ PASS" : "❌ FAIL"
                      }`
                    );
                    correctedResults.push({ input, expected, got: result, pass });
                  } catch (err) {
                    console.error(`      ❌ Error while re-testing input "${input}":`, err.message);
                    correctedResults.push({
                      input,
                      error: err.toString(),
                      pass: false,
                    });
                  }
                }
                testResults = correctedResults;
              }
            }
            // ------------------- end Retry Logic -------------------

            const allPassed =
              testResults.length > 0 && testResults.every((t) => t.pass);

            const row = stringify([
              {
                topic,
                subtopic,
                level: q.level,
                question: q.question,
                expected_output: q.expected_output || "",
                hint: q.hint,
                test_case_1: JSON.stringify(q.test_cases?.[0] || {}),
                test_case_2: JSON.stringify(q.test_cases?.[1] || {}),
                solution: finalSolution,
                test_results: allPassed ? "true" : "false",
              },
            ]);

            fs.appendFileSync(csvFileName, row);

            allQuestions.push({
              topic,
              subtopic,
              ...q,
              solution: { code: finalSolution },
              test_results: testResults,
            });
          }
        } catch (subErr) {
          console.error(`   ❌ Error in subtopic "${subtopic}":`, subErr.message);
          continue;
        }
      }
    }

    console.log(`\n✅ All questions processed and saved to ${csvFileName}`);
    res.json({ data: allQuestions, csv: csvFileName });
  } catch (error) {
    console.error("❌ Error in /generate:", error);
    res.status(500).json({ error: "Something went wrong" });
  }
});


// ---------- Normalization Helper ----------
function normalizeOutput2(output) {
  if (!output) return "";
  return output
    .replace(/\r?\n/g, " ")                 // collapse newlines
    .replace(/\s+/g, " ")                   // collapse multiple spaces
    .replace(/\b(Enter|Input)[^:]*:?/gi, "") // strip prompts like "Enter integer..." or "Input values..."
    .trim();
}

app.post("/generate-subtopic-details", async (req, res) => {
  const csvPath = `./CPP/CPP_description_results_${Date.now()}.csv`;
  const allData = [];

  for (const { topic, subtopics } of cppTopics) {
    for (const subtopic of subtopics) {
      try {
        console.log(`\n🚀 Processing: ${topic} -> ${subtopic}`);

        // ---------- Prompt ----------
        const prompt = `
            Generate details for the C++ subtopic: "${subtopic}" under topic "${topic}".
            Return JSON with the following fields:
            {
            "description": "short description (2-3 sentences)",
            "example_question": "one example question",
            "expected_output": "Expected program output",
            "solution": "C++ program using #include <iostream>, std::cin for input, and std::cout for output (❌ DO NOT print prompts like 'Enter a number:'. Only print actual results.)",
            "test_cases": [
                {"input": "...", "output": "...", "explanation": "..."},
                {"input": "...", "output": "...", "explanation": "..."}
            ],
            "note": "a useful note in 2-3 lines for ${subtopic}"
            }
            Make sure:
            - Valid JSON only (no markdown fences).
            - Indentation valid C++ code.
            - Code must compile with g++.
            - Outputs must exactly match test cases (no extra prompt text).
            `;


        // ---------- Initial API Call ----------
        let response = await safeGroqCall((groq) =>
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

        // ---------- Test Loop (max 5 tries: original + fixes) ----------
        let allPassed = false;
        let testResults = [];
        let attempts = 0;

        while (attempts < 5) {
          attempts++;
          console.log(`🔄 Testing attempt ${attempts}...`);

          testResults = [];
          allPassed = true;

          if (parsed.solution && parsed.test_cases) {
            for (const tc of parsed.test_cases) {
              try {
                const result = normalizeOutput2(await runCppTest(parsed.solution, tc.input));
                const expected = normalizeOutput2(tc.output);
                const pass = result === expected;
                console.log(
                  `   🧪 Input: ${tc.input} | Expected: ${expected} | Got: ${result} | ${pass ? "✅ PASS" : "❌ FAIL"}`
                );
                if (!pass) allPassed = false;
                testResults.push({ ...tc, got: result, pass });
              } catch (err) {
                console.error("❌ C execution error:", err.toString());
                allPassed = false;
                testResults.push({ ...tc, error: err.toString(), pass: false });
              }
            }
          }

          if (allPassed) break;

          // ---------- If failed, request fix ----------
          if (attempts < 5) {
            console.log("⚡ Fixing solution...");
            const fixPrompt = buildFixPrompt(subtopic, parsed.solution, parsed.test_cases, testResults);

            const fixResponse = await safeGroqCall((groq) =>
              groq.chat.completions.create({
                model: "openai/gpt-oss-120b",
                messages: [{ role: "user", content: fixPrompt }],
                temperature: 0.7,
              })
            );

            let fixedRaw = fixResponse.choices[0]?.message?.content || "{}";
            fixedRaw = cleanJSON(fixedRaw);

            try {
              const fixedParsed = JSON.parse(fixedRaw);
              parsed.solution = fixedParsed.solution || parsed.solution;
              parsed.test_cases = fixedParsed.test_cases || parsed.test_cases;
            } catch (err) {
              console.error("❌ Fix JSON parse error:", err.message);
            }
          }
        }

        // ---------- Prepare row for CSV ----------
        const row = {
          topic,
          subtopic,
          description: parsed.description || "",
          example_question: parsed.example_question || "",
          expected_output: parsed.expected_output || "",
          solution: parsed.solution || "",
          test_cases: JSON.stringify(parsed.test_cases || []),
          note: parsed.note || "",
          test_result: allPassed ? "true" : "false",
        };

        allData.push(row);

        // ---------- Append to CSV ----------
        const csvRow = stringify([row], {
          header: !fs.existsSync(csvPath),
          columns: [
            "topic",
            "subtopic",
            "description",
            "example_question",
            "expected_output",
            "solution",
            "test_cases",
            "note",
            "test_result",
          ],
        });
        fs.appendFileSync(csvPath, csvRow);

        console.log(`✅ Done: ${topic} -> ${subtopic} (Attempts: ${attempts}, Result: ${row.test_result})`);
      } catch (err) {
        console.error(`❌ Failed for ${subtopic}:`, err.message);
      }
    }
  }
  console.log(
    `✅ Description with examples generated, tested, corrected if needed, and saved to ${csvPath}`
  );
  res.json({ message: "Generation completed", data: allData });
});


app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
});
