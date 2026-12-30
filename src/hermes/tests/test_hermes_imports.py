"""The list of Hermes modules the plugin imports, held by a test: a new one must be added here, with its reason."""

from __future__ import annotations

import ast
import sys
import unittest

from support import PACKAGE_PATH, ROOT

#: Each Hermes module the plugin imports, the names it takes from it and why.
HERMES_IMPORTS = {
    "hermes_constants": ({"find_node_executable"}, "the Node Hermes itself runs"),
    "agent.runtime_cwd": ({"resolve_agent_cwd"}, "the agent's working directory, which a tool call is not told"),
    "agent.i18n": ({"get_language"}, "the language Hermes shows a person"),
    "agent.secret_scope": ({"current_secret_scope", "get_secret"}, "the calling profile's secrets, which the process does not tell apart"),
    "gateway.session_context": ({"get_session_env"}, "the conversation's route, which a tool handler is not told"),
}


def hermes_imports() -> list[tuple[str, str, set[str], bool]]:
    """Each import of a module outside the standard library: file, module, names, and whether it is inside a function."""
    found: list[tuple[str, str, set[str], bool]] = []
    for path in sorted((ROOT / PACKAGE_PATH).rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        inside = {id(node) for function in ast.walk(tree) if isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)) for node in ast.walk(function)}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imports = [(alias.name, {alias.name}) for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                imports = [(node.module, {alias.name for alias in node.names})]
            else:
                continue
            for module, names in imports:
                if module != "__future__" and module.split(".")[0] not in sys.stdlib_module_names:
                    found.append((path.name, module, names, id(node) in inside))
    return found


class HermesImportsTest(unittest.TestCase):
    def test_the_plugin_imports_exactly_the_listed_hermes_modules(self) -> None:
        imported: dict[str, set[str]] = {}
        for _, module, names, _ in hermes_imports():
            imported.setdefault(module, set()).update(names)
        self.assertEqual(imported, {module: names for module, (names, _) in HERMES_IMPORTS.items()})

    def test_each_is_imported_inside_a_function(self) -> None:
        for file, module, _, inside in hermes_imports():
            with self.subTest(file=file, module=module):
                self.assertTrue(inside, "the plugin loads where Hermes' package is absent")

    def test_each_has_a_reason(self) -> None:
        for module, (_, reason) in HERMES_IMPORTS.items():
            with self.subTest(module=module):
                self.assertTrue(reason.strip())


if __name__ == "__main__":
    unittest.main()
