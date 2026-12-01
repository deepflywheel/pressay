"""使用标准 HTMLParser 读取官方正文；格式失配必须失败，不能产出空检查。"""
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path


class OfficialPage(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.main = False
        self.skip = 0
        self.text = []
        self.ids = set()
        self.sections = set()
        self.strong = False

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "main":
            self.main = True
        if not self.main:
            return
        if tag in ("script", "style", "nav"):
            self.skip += 1
        if self.skip:
            return
        if tag == "strong":
            self.strong = True
        if tag == "h3" and values.get("id"):
            self.sections.add(values["id"])
        if tag == "li":
            identifier = values.get("id", "")
            if re.fullmatch(r"[1-9]\d*(?:\.\d+)+[a-z]*", identifier):
                self.ids.add(identifier)
            heading = values.get("data-sidenav", "")
            match = re.match(r"([1-9]\d*(?:\.\d+)+(?:\([a-z]\))?)\s", heading)
            if match:
                self.ids.add(match[1])

    def handle_endtag(self, tag):
        if tag == "strong":
            self.strong = False
        if self.main and tag in ("script", "style", "nav") and self.skip:
            self.skip -= 1
        if tag == "main":
            self.main = False

    def handle_data(self, data):
        if self.main and not self.skip:
            self.text.append(data)
            if self.strong:
                match = re.match(r"^\s*([1-9]\d*(?:\.\d+)+(?:\([a-z]\))?)(?:\s|$)", data)
                if match:
                    self.ids.add(match[1])


page = OfficialPage()
page.feed(Path(sys.argv[1]).read_text() if len(sys.argv) > 1 else sys.stdin.read())
body = " ".join(" ".join(page.text).split())
if len(body) < 100:
    raise ValueError("Apple 页面没有可识别的 main 正文，停止 iOS 发布")
print(json.dumps({"text": body, "ids": sorted(page.ids), "sections": sorted(page.sections)}))
