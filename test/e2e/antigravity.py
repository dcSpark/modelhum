from litellm.integrations.custom_logger import CustomLogger


class AntigravityTools(CustomLogger):
    async def async_pre_call_hook(self, user_api_key_dict, cache, data, call_type):
        # agy 1.6.2 labels tool results as model turns. LiteLLM 1.114.2 only
        # converts functionResponse to a tool message on the user side.
        for turn in data.get("contents", []):
            parts = turn.get("parts", [])
            if turn.get("role") == "model" and parts and all("functionResponse" in part for part in parts):
                turn["role"] = "user"
        return data


tools = AntigravityTools()
