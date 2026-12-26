import React, { useState } from 'react';
import { Check, X } from 'lucide-react';

export interface QuizQuestion {
  q: string;
  options: string[];
  ans: number;
  why: string;
}

export interface QuizPayload {
  type: 'quiz';
  questions: QuizQuestion[];
}

const LETTERS = ['A', 'B', 'C', 'D'] as const;

/**
 * Pull a quiz object out of an assistant reply.
 * Accepts raw JSON or a single fenced block. Returns null when the shape is wrong.
 */
export function parseQuizContent(raw: string): QuizPayload | null {
  if (!raw?.trim()) return null;

  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) text = fenced[1].trim();

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (obj.type !== 'quiz' || !Array.isArray(obj.questions) || obj.questions.length === 0) {
    return null;
  }

  const questions: QuizQuestion[] = [];
  for (const item of obj.questions) {
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    if (typeof row.q !== 'string' || !row.q.trim()) return null;
    if (!Array.isArray(row.options) || row.options.length !== 4) return null;
    if (!row.options.every((option) => typeof option === 'string' && option.trim().length > 0)) {
      return null;
    }
    if (typeof row.ans !== 'number' || !Number.isInteger(row.ans) || row.ans < 0 || row.ans > 3) {
      return null;
    }
    if (typeof row.why !== 'string') return null;
    questions.push({
      q: row.q.trim(),
      options: row.options.map((option) => (option as string).trim()),
      ans: row.ans,
      why: row.why.trim(),
    });
  }

  return { type: 'quiz', questions };
}

interface QuizCardProps {
  quiz: QuizPayload;
}

export const QuizCard: React.FC<QuizCardProps> = ({ quiz }) => {
  const [picks, setPicks] = useState<Record<number, number>>({});

  const score = quiz.questions.reduce(
    (total, question, index) => total + (picks[index] === question.ans ? 1 : 0),
    0
  );

  const choose = (questionIndex: number, optionIndex: number) => {
    setPicks((current) => {
      if (current[questionIndex] !== undefined) return current;
      return { ...current, [questionIndex]: optionIndex };
    });
  };

  return (
    <div className="w-full rounded-2xl border border-indigo-400/25 bg-gradient-to-b from-[#1a1533] to-[#0c1220] p-3 shadow-lg shadow-indigo-950/40">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">Practice quiz</p>
        <span className="text-[10px] font-medium text-slate-400">{quiz.questions.length} questions</span>
      </div>

      <div className="space-y-3">
        {quiz.questions.map((question, questionIndex) => {
          const picked = picks[questionIndex];
          const locked = picked !== undefined;
          return (
            <div
              key={`${questionIndex}-${question.q}`}
              className="rounded-xl border border-white/10 bg-white/5 p-2.5"
            >
              <p className="mb-2 text-[12px] font-semibold leading-snug text-slate-100">
                {questionIndex + 1}. {question.q}
              </p>
              <div className="grid grid-cols-1 gap-1.5">
                {question.options.map((option, optionIndex) => {
                  const isPick = picked === optionIndex;
                  const isRight = optionIndex === question.ans;
                  let tone =
                    'border-white/10 bg-[#12182b]/80 text-slate-200 hover:border-indigo-400/60 hover:bg-indigo-500/15';
                  if (locked && isRight) {
                    tone = 'border-emerald-400/70 bg-emerald-500/15 text-emerald-100';
                  } else if (locked && isPick) {
                    tone = 'border-rose-400/70 bg-rose-500/15 text-rose-100';
                  } else if (locked) {
                    tone = 'border-white/5 bg-white/5 text-slate-500';
                  }

                  return (
                    <button
                      key={`${questionIndex}-${optionIndex}`}
                      type="button"
                      disabled={locked}
                      onClick={() => choose(questionIndex, optionIndex)}
                      className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-[11px] leading-snug transition-all ${tone} ${
                        locked ? 'cursor-default' : 'cursor-pointer active:scale-[0.99]'
                      }`}
                    >
                      <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-indigo-500/20 text-[10px] font-bold text-indigo-200">
                        {LETTERS[optionIndex]}
                      </span>
                      <span className="flex-1">{option}</span>
                      {locked && isRight && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300" />}
                      {locked && isPick && !isRight && <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />}
                    </button>
                  );
                })}
              </div>
              {locked && question.why && (
                <p className="mt-2 text-[11px] leading-relaxed text-slate-300">
                  <span className="font-semibold text-indigo-300">Why: </span>
                  {question.why}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5">
        <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">Score</span>
        <span className="text-xs font-bold text-indigo-200">
          {score} / {quiz.questions.length}
        </span>
      </div>
    </div>
  );
};
