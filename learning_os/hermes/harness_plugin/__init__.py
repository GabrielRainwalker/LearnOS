"""Hermes native registration. Do not install into the live profile yet."""
from learning_os.hermes.harness_plugin.adapter import Adapter, TOOL_NAME
from learning_os.harness.contracts import TutorTurn
import json

adapter = None


def register(ctx):
    global adapter
    adapter = Adapter(offline_test_mode=ctx.get_config("offline_test_mode", False) is True)
    ctx.register_tool(name=TOOL_NAME, toolset="learning_os", schema={"name": TOOL_NAME,
                      "description": "Propose one canonical Learning_OS tutor action; cannot write mastery.",
                      "parameters": TutorTurn.schema()}, handler=handle_tool)
    ctx.register_hook("pre_tool_call", adapter.pre_tool_call)
    ctx.register_hook("pre_llm_call", adapter.pre_llm_call)
    ctx.register_hook("transform_llm_output", adapter.transform_llm_output)
    ctx.register_middleware("tool_execution", adapter.tool_execution)
    ctx.register_middleware("llm_request", adapter.llm_request)
    ctx.register_middleware("llm_execution", adapter.llm_execution)


def handle_tool(args, *, session_id="", **kwargs):
    # This commit's registry accepts JSON strings, not arbitrary dictionaries.
    return json.dumps(adapter.handle(args, session_id=session_id, **kwargs), ensure_ascii=False)
