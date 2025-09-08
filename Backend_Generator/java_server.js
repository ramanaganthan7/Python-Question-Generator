import express from "express";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { exec } from "child_process";
import fs from "fs";
import path from "path";
import { stringify } from "csv-stringify/sync";
import { javaTopics } from "./Topics/javaTopics.js";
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

// ------------------- Run Java Code -------------------
function runJavaTest(solutionCode, testInput) {
  return new Promise((resolve, reject) => {
    const tempJavaFile = path.join(process.cwd(), "TempSolution.java");
    const tempClassFile = path.join(process.cwd(), "TempSolution.class");
    const className = "TempSolution";

    console.log("\n🛠️ [runJavaTest] Starting Java test execution...");

    // Cleanup helper
    const cleanup = () => {
      try {
        if (fs.existsSync(tempJavaFile)) fs.unlinkSync(tempJavaFile);
        if (fs.existsSync(tempClassFile)) fs.unlinkSync(tempClassFile);
        console.log("   🧹 Cleanup successful.");
      } catch (err) {
        console.warn("   ⚠️ Cleanup warning:", err.message);
      }
    };

    try {
      // Write Java file
      fs.writeFileSync(tempJavaFile, solutionCode.replace(/\\n/g, "\n"));
      console.log("   📄 Written TempSolution.java");

      // Compile
      const javacPath = "C:\\Program Files\\Java\\jdk-24\\bin\\javac.exe";
      exec(`"${javacPath}" "${tempJavaFile}"`, (compileErr) => {
        if (compileErr) {
          console.error("   ❌ Compilation failed:", compileErr.message);
          cleanup();
          return reject(`Compilation failed: ${compileErr.message}`);
        }

        console.log("   ✅ Compilation successful.");

        // Run
        const javaPath = "C:\\Program Files\\Java\\jdk-24\\bin\\java.exe";
        const child = exec(
          `"${javaPath}" ${className}`,
          (error, stdout, stderr) => {
            console.log("   ⏹️ Execution finished.");
            cleanup(); // ✅ Always cleanup after execution

            if (error) {
              console.error("   ❌ Runtime error:", stderr || error.message);
              return reject(stderr || error.message);
            }

            console.log("   ✅ Execution successful, output captured.");
            resolve(normalizeOutput(stdout));
          }
        );

        if (testInput) {
          console.log(`   ⌨️ Providing input: "${testInput}"`);
          child.stdin.write(testInput + "\n");
        }
        child.stdin.end();
      });
    } catch (err) {
      cleanup();
      reject(`File write or execution error: ${err.message}`);
    }
  });
}


// ------------------- Prompt Builders -------------------
function buildPrompt(topic, subtopic) {
  return `
Generate 3 Java trainee questions for the subtopic: "${subtopic}" under topic "${topic}".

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
      "code": "Java program with public class TempSolution and a main method. Use Scanner for input and System.out.println for output.",
      "sample_input": "Input example",
      "sample_output": "Exact output"
    }
  }
]

Make sure:
- Each question has exactly 2 test cases.
- Code compiles and runs with javac/java.
- Use java.util.Scanner for input and System.out.println for output.
- Only valid JSON (no markdown fences).
-Return only valid JSON.
-Do not include markdown fences, backticks, or escape characters.

  `;
}


function buildFixPrompt(question, oldCode, testCases, testResults) {
  return `
The following Java solution failed its test cases.

Question: ${question}

Broken Code:
\`\`\`java
${oldCode.replace(/\\n/g, "\n")}
\`\`\`

Test Cases:
${JSON.stringify(testCases, null, 2)}

Test Results:
${JSON.stringify(testResults, null, 2)}

Please provide a corrected Java program that works with these test cases.
Requirements:
- Program must have a public class TempSolution with a main method.
- Use java.util.Scanner for input and System.out.println for output.
- Handle both single-line (//) and multi-line (/* ... */) comments if relevant.
- Preserve all original newlines, even inside multi-line comments.
- Do not remove or merge non-comment characters.
Return JSON only in this format:
{
  "code": "Corrected Java program.",
  "note": "What was fixed in the solution"
}
Return only JSON, no markdown fences.
  `;
}
// ------------------- Format Java Code -------------------
function formatJavaCode(code) {
  if (!code) return "";
  return code
    .replace(/\r\n/g, "\n")        // normalize line endings
    .replace(/[ \t]+$/gm, "")      // remove trailing spaces
    .trim();
}


// ------------------- Route: Generate & Test -------------------
app.get("/generate", async (req, res) => {
  try {
    const allQuestions = [];
    const csvFileName = `./Java/Java_questions_results_${Date.now()}.csv`;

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

    for (const topicObj of javaTopics) {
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
                  const raw = await runJavaTest(finalSolution, input);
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
                    const raw = await runJavaTest(finalSolution, input);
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
                solution: formatJavaCode(finalSolution),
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
  const csvPath = `./Java/Java_description_results_${Date.now()}.csv`;
  const allData = [];

  for (const { topic, subtopics } of javaTopics) {
    for (const subtopic of subtopics) {
      try {
        console.log(`\n🚀 Processing: ${topic} -> ${subtopic}`);

       // ---------- Prompt ----------
const prompt = `
    Generate details for the Java subtopic: "${subtopic}" under topic "${topic}".
    Return JSON with the following fields:
    {
    "description": "short description (2-3 sentences)",
    "example_question": "one example question",
    "expected_output": "Expected program output",
    "solution": "Java program with public class TempSolution and a main method. Use java.util.Scanner for input and System.out.println for output (❌ DO NOT print prompts like 'Enter a number:'. Only print actual results.)",
    "test_cases": [
        {"input": "...", "output": "...", "explanation": "..."},
        {"input": "...", "output": "...", "explanation": "..."}
    ],
    "note": "a useful note in 2-3 lines for ${subtopic}"
    }
    Make sure:
    - Valid JSON only (no markdown fences).
    - Indentation valid Java code.
    - Code must compile with javac.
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
                const result = normalizeOutput2(await runJavaTest(parsed.solution, tc.input));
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
          solution: formatJavaCode(parsed.solution || ""),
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
