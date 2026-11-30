import tseslint from "typescript-eslint";
import { approvedComment } from "./scripts/comment-policy.mjs";

function commentRule(message, matches) {
  return {
    meta: {
      type: "problem",
      schema: [],
      messages: { rejected: message }
    },
    create(context) {
      return {
        Program(node) {
          for (const comment of context.sourceCode.getAllComments()) {
            if (matches(comment.value.trimStart(), comment, context)) {
              context.report({ node, loc: comment.loc, messageId: "rejected" });
            }
          }
        }
      };
    }
  };
}

const policy = {
  rules: {
    comments: commentRule(
      "R03: Comment has no owner-approved exception.",
      (text, comment, context) => !approvedComment(context.sourceCode.text, context.filename, comment)
    ),
    "eslint-directives": commentRule(
      "R06: Inline ESLint configuration is forbidden.",
      text => /^(?:eslint(?:-disable(?:-next-line|-line)?|-enable|-env)?|globals?|exported)(?:\s|$)/u.test(text)
    ),
    "typescript-directives": commentRule(
      "R07: TypeScript suppression is forbidden.",
      text => /^\/*\s*@ts-(?:ignore|expect-error|nocheck)\b/u.test(text)
    )
  }
};

export default [
  { ignores: ["**/dist/**", "**/dist-tests/**"] },
  {
    files: ["{apps,packages,tests}/**/*.ts", "scripts/**/*.mjs", "verification/**/*.mjs", "eslint.config.mjs"],
    linterOptions: { noInlineConfig: true },
    plugins: { "pipeline-ar": policy },
    rules: {
      "pipeline-ar/comments": "error",
      "pipeline-ar/eslint-directives": "error",
      "pipeline-ar/typescript-directives": "error"
    }
  },
  {
    files: ["{apps,packages,tests}/**/*.ts"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
      "no-empty": "error"
    },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    }
  }
];
