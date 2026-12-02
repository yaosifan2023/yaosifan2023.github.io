from dataclasses import dataclass
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile


@dataclass(frozen=True)
class Skill:
    name: str
    description: str
    instructions: str


SKILLS = {
    "write-documents": Skill("创作文档", "起草或改写邮件、方案和汇报。",
        "先按对象、用途和语气组织正文。保留素材中的关键事实。缺少的数据用待确认项标注。"),
    "analyze-data": Skill("分析数据", "检查数据并提炼结论。",
        "确认指标定义和数据范围。区分观察、推断和建议，提供能从材料中复核的关键计算。"),
    "develop-code": Skill("代码开发", "梳理需求、审查代码或给出实现方案。",
        "先识别正常入口、边界和兼容性，再给出最小可行改动与验证方法。"),
    "design-ui": Skill("界面设计", "整理页面结构和交互反馈。",
        "按主要任务组织页面。覆盖空状态、加载和错误反馈，说明移动端布局变化。"),
    "make-slides": Skill("制作演示", "根据资料生成逐页演示提纲。",
        "每页只表达一个结论，注明应放的证据和图表。按受众关心的问题排序。"),
}


def skill_archive(slug, skill):
    document = (
        f"---\nname: {slug}\ndescription: {skill.description}\n---\n\n"
        f"# {skill.name}\n\n{skill.instructions}\n"
    )
    content = BytesIO()
    with ZipFile(content, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(f"{slug}/SKILL.md", document)
    return content.getvalue()

