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
  const dateStr = dt.toISOString().split("T")[0];
  const timeStr = dt.toTimeString().split(" ")[0].replace(/:/g, "-");
  const fileName = path.join("./pseudocode", `${name}_${level}_${dateStr}_${timeStr}.csv`);
  console.log(`[LOG] CSV file will be created at: ${fileName}`);
  return fileName;
}

// ------------------- Random topics -------------------
const pseudoTopics = [
  "Array: Find Maximum/Minimum",
  "Array: Sum of Elements",
  "Array: Reverse Array",
  "Array: Second Largest Element",
  "Array: Check if Sorted",
  "String: Reverse String",
  "String: Count Vowels and Consonants",
  "String: Check Palindrome",
  "String: Find Length Without Library",
  "String: Compare Two Strings",
  "Linked List: Insert Node",
  "Linked List: Delete Node",
  "Linked List: Traverse and Print",
  "Linked List: Find Length",
  "Linked List: Search Element",
  "Stack: Implement Stack",
  "Stack: Push and Pop Operations",
  "Stack/Queue: Check if Empty",
  "Queue: Implement Queue",
  "Queue: Enqueue and Dequeue Operations",
  "Math: Factorial of a Number",
  "Math: Fibonacci Series",
  "Math: Check Prime Number",
  "Math: Find GCD/LCM",
  "Math: Sum of Digits",
  "Sorting: Bubble Sort",
  "Sorting: Selection Sort",
  "Searching: Linear Search",
  "Searching: Binary Search",
  "Recursion: Factorial Using Recursion",
  "Recursion: Fibonacci Using Recursion",
  "Recursion: Reverse Number Using Recursion",
  "Recursion: Sum of Natural Numbers Using Recursion",
  "Loops: Print Even/Odd Numbers",
  "Loops: Count Even and Odd Numbers",
  "Loops: Sum of First N Numbers",
  "Loops: Multiplication Table",
  "Loops: Print Star Patterns",
  "Misc: Swap Two Numbers",
  "Misc: Largest of Three Numbers",
  "Misc: Decimal to Binary Conversion",
  "Misc: Check Leap Year",
  "Misc: Find Power of a Number"
];

// ------------------- POST endpoint -------------------
app.post("/generate-pseudocode-questions", async (req, res) => {
  try {
    const { name, level, numQuestions } = req.body;
    console.log(`[LOG] Request received - Name: ${name}, Level: ${level}, NumQuestions: ${numQuestions}`);

    if (!name || !level || !numQuestions) {
      console.error("[ERROR] Missing required fields in request");
      return res.status(400).json({ error: "Missing required fields" });
    }

    // Ensure CSV folder exists
    const csvDir = path.join("./pseudocode");
    if (!fs.existsSync(csvDir)) {
      fs.mkdirSync(csvDir, { recursive: true });
      console.log("[LOG] CSV directory created:", csvDir);
    }

    const csvFile = generateCSVFileName(name, level);

    // CSV header
    const header = [
      "S.No",
      "Topic",
      "Question (with Pseudo Code)",
      "Options (JSON)",
      "Correct Option",
      "Solution (Output)",
      "Explanation"
    ];
    let csvRows = [];
    let serialNo = 1;

    // Shuffle topics and pick as many as numQuestions
    const shuffledTopics = pseudoTopics.sort(() => 0.5 - Math.random());
    const selectedTopics = shuffledTopics.slice(0, numQuestions);

    for (const topic of selectedTopics) {
      console.log(`[LOG] Generating question for topic: ${topic}`);

      const prompt = `
      Generate 1 ${level} pseudo code question for the topic: "${topic}".
      The question must include the full pseudo-code in it.
      Provide 4 unique options (as JSON), indicate the correct option number (1-4), provide the solution (output of the pseudo-code), and give an explanation.
      Format strictly as JSON:
      [
        {
          "question": "Question text including pseudo-code",
          "options": ["Option 1", "Option 2", "Option 3", "Option 4"],
          "solution": "Correct output of the pseudo-code",
          "correct_option": 2,
          "explanation": "Explain the solution"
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
      console.log(`[LOG] Received response: ${content}`);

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
          topic,
          `"${q.question.replace(/"/g, '""')}"`, // question includes pseudo-code
          JSON.stringify(q.options),
          q.correct_option,
          `"${q.solution.replace(/"/g, '""')}"`, // output of the code
          q.explanation
        ]);
      }
    }

    // Write CSV
    const csvData = stringify(csvRows, { header: true, columns: header });
    fs.writeFileSync(csvFile, csvData);
    console.log(`[LOG] CSV file written successfully: ${csvFile}`);

    res.json({ message: "Pseudo code questions generated", csvFile });
  } catch (err) {
    console.error("[ERROR] Server error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
});
