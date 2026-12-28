from __future__ import annotations

import os
import sys
import unittest

from mcp import Client, StdioServerParameters

from fin_analysis.errors import FinAnalysisError
from fin_analysis.mcp_server import create_server
from tests.support import ServiceTestCase, fetched, news


class McpServerTests(ServiceTestCase, unittest.IsolatedAsyncioTestCase):
    async def call(self, tool: str, **arguments):
        async with Client(create_server(lambda: self.service)) as client:
            return await client.call_tool(tool, arguments)

    async def test_get_news(self) -> None:
        self.finnhub.return_value = fetched(news())
        result = await self.call("get_news", symbol="aapl")
        self.assertFalse(result.is_error)
        self.assertEqual(result.structured_content["news"][0]["title"], "Apple beats estimates")

    async def test_report_fetches_on_demand(self) -> None:
        self.finnhub.return_value = fetched(news())
        result = await self.call("get_sentiment_report", symbol="AAPL", days=3)
        self.assertEqual(result.structured_content["total_news"], 1)
        self.assertEqual(result.structured_content["overall_sentiment"], "positive")

    async def test_expected_errors_reach_the_model(self) -> None:
        self.alpha_vantage.side_effect = self.finnhub.side_effect = FinAnalysisError("limit", "RATE_LIMITED")
        result = await self.call("get_news", symbol="AAPL")
        self.assertTrue(result.is_error)
        self.assertIn("RATE_LIMITED", result.content[0].text)

    async def test_out_of_range_arguments_are_rejected(self) -> None:
        self.assertTrue((await self.call("get_news", symbol="AAPL", days=0)).is_error)

    async def test_real_stdio_process(self) -> None:
        env = {**os.environ, "FIN_ANALYSIS_HOME": str(self.home), "ALPHA_VANTAGE_API_KEY": "", "FINNHUB_API_KEY": ""}
        params = StdioServerParameters(command=sys.executable, args=["-m", "fin_analysis", "serve"], env=env)
        async with Client(params) as client:
            tools = {tool.name for tool in (await client.list_tools()).tools}
            result = await client.call_tool("get_news", {"symbol": "AAPL"})
        self.assertEqual(tools, {"get_news", "get_sentiment_report"})
        self.assertTrue(result.is_error)
        self.assertIn("NO_API_KEY", result.content[0].text)


if __name__ == "__main__":
    unittest.main()
