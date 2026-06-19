#!/usr/bin/env python3
# DEV TOOL ONLY - NOT LAUNCHED BY THE APP.
# Reads ANTHROPIC_API_KEY from environment. Executes shell commands via the Claude API.
# Do not run in CI or automated environments without explicit review.
"""
Claude Agent with full tool access (bash, file operations, git, etc.)
Uses your Anthropic API credits to run autonomous tasks.

Usage:
    python scripts/dev/claude_agent.py "your task here"

Set ANTHROPIC_API_KEY environment variable with your API key first.
"""

import anthropic
import os
import sys
import subprocess
import json
from pathlib import Path


def run_bash(command: str) -> str:
    """Execute a bash command and return output."""
    try:
        result = subprocess.run(
            command,
            shell=True,
            capture_output=True,
            text=True,
            timeout=60
        )
        output = result.stdout
        if result.stderr:
            output += f"\nSTDERR:\n{result.stderr}"
        if result.returncode != 0:
            output += f"\n[Exit code: {result.returncode}]"
        return output
    except subprocess.TimeoutExpired:
        return "Command timed out after 60 seconds"
    except Exception as e:
        return f"Error executing command: {str(e)}"


def read_file(path: str) -> str:
    """Read a file and return its contents."""
    try:
        file_path = Path(path)
        if not file_path.exists():
            return f"File not found: {path}"
        if file_path.is_dir():
            return f"Path is a directory: {path}"
        with open(file_path, 'r', encoding='utf-8') as f:
            return f.read()
    except Exception as e:
        return f"Error reading file: {str(e)}"


def write_file(path: str, content: str) -> str:
    """Write content to a file."""
    try:
        file_path = Path(path)
        file_path.parent.mkdir(parents=True, exist_ok=True)
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(content)
        return f"File written: {path}"
    except Exception as e:
        return f"Error writing file: {str(e)}"


def edit_file(path: str, old_string: str, new_string: str) -> str:
    """Replace text in a file (similar to Claude Code Edit tool)."""
    try:
        file_path = Path(path)
        if not file_path.exists():
            return f"File not found: {path}"

        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read()

        if old_string not in content:
            return f"Old string not found in file. Cannot perform replacement."

        new_content = content.replace(old_string, new_string)

        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(new_content)

        return f"File edited: {path}"
    except Exception as e:
        return f"Error editing file: {str(e)}"


def list_files(pattern: str = "*") -> str:
    """List files matching a glob pattern."""
    try:
        cwd = Path.cwd()
        matches = list(cwd.glob(pattern))
        if not matches:
            return f"No files matching pattern: {pattern}"
        return "\n".join(str(p.relative_to(cwd)) for p in sorted(matches)[:100])
    except Exception as e:
        return f"Error listing files: {str(e)}"


def search_files(pattern: str, directory: str = ".") -> str:
    """Search for text in files using grep (AGCAT-1: arg array, no shell=True)."""
    try:
        # Use argument array — never shell=True here — pattern/directory are user-supplied
        args = [
            "grep", "-r", pattern, directory,
            "--include=*.py", "--include=*.ts", "--include=*.tsx",
            "--include=*.js", "--include=*.rs", "--include=*.json", "--include=*.md",
        ]
        result = subprocess.run(
            args,
            shell=False,
            capture_output=True,
            text=True,
            timeout=30
        )
        return result.stdout if result.stdout else "No matches found"
    except Exception as e:
        return f"Error searching files: {str(e)}"


def execute_tool(tool_name: str, tool_input: dict) -> str:
    """Execute a tool and return the result."""
    if tool_name == "bash":
        return run_bash(tool_input.get("command", ""))
    elif tool_name == "read":
        return read_file(tool_input.get("path", ""))
    elif tool_name == "write":
        return write_file(tool_input.get("path", ""), tool_input.get("content", ""))
    elif tool_name == "edit":
        return edit_file(
            tool_input.get("path", ""),
            tool_input.get("old_string", ""),
            tool_input.get("new_string", "")
        )
    elif tool_name == "glob":
        return list_files(tool_input.get("pattern", "*"))
    elif tool_name == "grep":
        return search_files(tool_input.get("pattern", ""), tool_input.get("directory", "."))
    else:
        return f"Unknown tool: {tool_name}"


def get_tools() -> list:
    """Define available tools for Claude."""
    return [
        {
            "name": "bash",
            "description": "Execute bash/shell commands on your machine",
            "input_schema": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "The bash command to execute"
                    }
                },
                "required": ["command"]
            }
        },
        {
            "name": "read",
            "description": "Read the contents of a file",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Path to the file to read"
                    }
                },
                "required": ["path"]
            }
        },
        {
            "name": "write",
            "description": "Write content to a file (creates if doesn't exist)",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Path to the file to write"
                    },
                    "content": {
                        "type": "string",
                        "description": "Content to write to the file"
                    }
                },
                "required": ["path", "content"]
            }
        },
        {
            "name": "edit",
            "description": "Replace text in an existing file",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Path to the file"
                    },
                    "old_string": {
                        "type": "string",
                        "description": "Text to find and replace"
                    },
                    "new_string": {
                        "type": "string",
                        "description": "Replacement text"
                    }
                },
                "required": ["path", "old_string", "new_string"]
            }
        },
        {
            "name": "glob",
            "description": "List files matching a glob pattern",
            "input_schema": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Glob pattern (e.g., '**/*.ts', 'src/**/*.rs')"
                    }
                },
                "required": ["pattern"]
            }
        },
        {
            "name": "grep",
            "description": "Search for text in files",
            "input_schema": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Text pattern to search for"
                    },
                    "directory": {
                        "type": "string",
                        "description": "Directory to search in (default: current directory)"
                    }
                },
                "required": ["pattern"]
            }
        }
    ]


def run_agent(task: str):
    """Run the Claude agent with the given task."""
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        print("ERROR: ANTHROPIC_API_KEY environment variable not set")
        print("Set it with: export ANTHROPIC_API_KEY='your-api-key'")
        sys.exit(1)

    client = anthropic.Anthropic(api_key=api_key)

    messages = [
        {
            "role": "user",
            "content": task
        }
    ]

    system_prompt = """You are a skilled software engineer with full access to the user's computer.
You can read files, execute commands, modify code, run builds, execute tests, and perform any development task.

When the user gives you a task:
1. Understand what needs to be done
2. Use the available tools to accomplish it
3. Read relevant files to understand the codebase
4. Make necessary changes
5. Test your changes (run tests, builds, etc.)
6. Report what you've done and the results

Be thorough, proactive, and autonomous. You are fully empowered to make changes needed to complete the task.
Use bash for complex operations - you have full shell access.
Always verify your work before declaring success."""

    print(f"🤖 Claude Agent Starting")
    print(f"📋 Task: {task}")
    print("=" * 60)

    iteration = 0
    max_iterations = 20

    while iteration < max_iterations:
        iteration += 1

        # Call Claude with tools
        response = client.messages.create(
            model="claude-opus-4-7",
            max_tokens=4096,
            system=system_prompt,
            tools=get_tools(),
            messages=messages
        )

        # Check if Claude is done
        if response.stop_reason == "end_turn":
            print("\n✅ Task completed!")
            # Print any final text
            for block in response.content:
                if hasattr(block, 'text'):
                    print(f"\n{block.text}")
            break

        # Process tool calls
        tool_calls_made = False
        for block in response.content:
            if hasattr(block, 'type') and block.type == "tool_use":
                tool_calls_made = True
                tool_name = block.name
                tool_input = block.input
                tool_use_id = block.id

                print(f"\n🔧 Using tool: {tool_name}")
                if tool_name == "bash":
                    print(f"   Command: {tool_input.get('command', '')[:80]}...")
                elif tool_name in ["read", "write", "edit"]:
                    print(f"   File: {tool_input.get('path', '')}")

                # Execute the tool
                result = execute_tool(tool_name, tool_input)

                # Add assistant response and tool result to messages
                messages.append({
                    "role": "assistant",
                    "content": response.content
                })

                messages.append({
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_use_id,
                            "content": result
                        }
                    ]
                })
                break  # Process one tool at a time

        # If Claude didn't use any tools, we're done
        if not tool_calls_made:
            print("\n✅ Task completed!")
            for block in response.content:
                if hasattr(block, 'text'):
                    print(f"\n{block.text}")
            break

    if iteration >= max_iterations:
        print(f"\n⚠️  Max iterations ({max_iterations}) reached")


if __name__ == "__main__":
    # GCAT-12: Safety gate — this script has FULL shell and filesystem access.
    # It executes arbitrary shell commands via subprocess(shell=True) with your API key.
    # Only run this in a trusted development environment, never in production or on untrusted input.
    _WARNING = """
╔══════════════════════════════════════════════════════════════════╗
║  ⚠  DEVELOPER TOOL — FULL SHELL + FILESYSTEM ACCESS             ║
║  This script runs shell commands and writes files autonomously.  ║
║  Only use in a trusted dev environment on trusted prompts.       ║
║  Pass --i-understand-full-access to proceed.                     ║
╚══════════════════════════════════════════════════════════════════╝
"""
    if "--i-understand-full-access" not in sys.argv:
        print(_WARNING)
        sys.exit(1)

    # Remove the flag before parsing the task
    args = [a for a in sys.argv[1:] if a != "--i-understand-full-access"]

    if not args:
        print("Usage: python scripts/dev/claude_agent.py --i-understand-full-access \"your task here\"")
        sys.exit(1)

    task = " ".join(args)
    run_agent(task)
