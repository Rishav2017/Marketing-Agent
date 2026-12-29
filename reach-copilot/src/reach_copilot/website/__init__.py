"""Reads a customer's own public website. Everything it returns is untrusted data."""

from reach_copilot.website.fetch import Network
from reach_copilot.website.reader import read_website
from reach_copilot.website.results import Limits, Page, Problem, Reason, Website

__all__ = ["Limits", "Network", "Page", "Problem", "Reason", "Website", "read_website"]
