__version__ = "0.2.0"

from .service import StockNewsAnalyzer
from .core.analyzer import NewsAnalyzer
from .core.db import NewsDatabase
from .core.collector import NewsCollector
from .core.models import NewsItem

__all__ = [
    "__version__",
    "StockNewsAnalyzer",
    "NewsAnalyzer",
    "NewsDatabase",
    "NewsCollector",
    "NewsItem",
]

