/**
 * claw-ctx v5.7.0 — Recap Formatter
 *
 * Formats session recaps for injection into context.
 * Provides user-friendly display text for session continuity.
 *
 * Copyright 2026 Peter Cheng
 * Licensed under the Apache License, Version 2.0
 */

import type { Recap } from "./types.js";

export interface RecapFormatOptions {
  /** Include timestamp (default: false) */
  includeTimestamp?: boolean;
  /** Include session ID (default: false) */
  includeSessionId?: boolean;
  /** Maximum length for whatWereWeDoing (default: 200) */
  maxLength?: number;
  /** Style for formatting (default: "compact") */
  style?: "friendly" | "compact" | "detailed";
}

const DEFAULT_OPTIONS: Required<RecapFormatOptions> = {
  includeTimestamp: false,
  includeSessionId: false,
  maxLength: 200,
  // v6.17.3: Compact is the default — injected recaps must stay single-line.
  style: "compact",
};

/**
 * RecapFormatter - Formats recaps for context injection
 *
 * Usage:
 *   const formatter = new RecapFormatter();
 *   const text = formatter.format(recap);
 *   console.log(text); // "Last: ... | Next: ..."
 */
export class RecapFormatter {
  private _options: Required<RecapFormatOptions>;

  constructor(options?: RecapFormatOptions) {
    this._options = { ...DEFAULT_OPTIONS, ...options };
  }

  /**
   * Format a recap for injection.
   */
  format(recap: Recap): string {
    // v6.17.3: Compact output must be a single line, so collapse any
    // newlines/whitespace before truncating.
    const source =
      this._options.style === "compact"
        ? this.toSingleLine(recap.whatWereWeDoing)
        : recap.whatWereWeDoing;
    const truncated = this.truncate(source, this._options.maxLength);

    switch (this._options.style) {
      case "compact":
        return this.formatCompact(recap, truncated);
      case "detailed":
        return this.formatDetailed(recap, truncated);
      case "friendly":
      default:
        return this.formatFriendly(recap, truncated);
    }
  }

  /**
   * Format in friendly style (default).
   */
  private formatFriendly(recap: Recap, truncated: string): string {
    const lines = [
      `📋 **Last Session**`,
      ``,
      `**What we were doing:** ${truncated}`,
      ``,
      `**Next step:** ${recap.whatIsNext}`,
    ];

    if (this._options.includeTimestamp) {
      lines.push(``, `_Generated: ${new Date(recap.timestamp).toLocaleString()}_`);
    }

    if (this._options.includeSessionId && recap.sessionId) {
      lines.push(``, `_Session: ${recap.sessionId}_`);
    }

    return lines.join("\n");
  }

  /**
   * Format in compact style: one line, no Markdown headings.
   * Example: `Last: ... | Next: ...`
   */
  private formatCompact(recap: Recap, truncated: string): string {
    return `Last: ${truncated} | Next: ${this.toSingleLine(recap.whatIsNext)}`;
  }

  /**
   * Format in detailed style.
   */
  private formatDetailed(recap: Recap, truncated: string): string {
    const lines = [
      `## Session Recap`,
      ``,
      `### What We Were Doing`,
      truncated,
      ``,
      `### Next Step`,
      recap.whatIsNext,
    ];

    if (this._options.includeTimestamp) {
      lines.push(``, `**Timestamp:** ${new Date(recap.timestamp).toLocaleString()}`);
    }

    if (this._options.includeSessionId && recap.sessionId) {
      lines.push(`**Session ID:** ${recap.sessionId}`);
    }

    return lines.join("\n");
  }

  /**
   * Collapse all whitespace (including newlines) into single spaces.
   */
  private toSingleLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
  }

  /**
   * Truncate text to max length.
   */
  private truncate(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return text.substring(0, Math.max(0, maxLength - 3)) + "...";
  }
}
