import React from "react";
import { Document, Link, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { getTemplateSpec } from "@/lib/resume/templates";
import { DEFAULT_SECTION_ORDER, DEFAULT_SECTION_TITLES, type BuilderResume } from "@/types/resume";

function resolvePdfFonts(fontFamily?: string): { regular: string; bold: string; italic: string } {
  const lower = (fontFamily || "").toLowerCase();
  if (
    lower.includes("times") ||
    lower.includes("georgia") ||
    lower.includes("serif") ||
    lower.includes("garamond") ||
    lower.includes("cambria") ||
    lower.includes("palatino") ||
    lower.includes("playfair") ||
    lower.includes("merriweather")
  ) {
    return { regular: "Times-Roman", bold: "Times-Bold", italic: "Times-Italic" };
  }
  if (
    lower.includes("mono") ||
    lower.includes("courier") ||
    lower.includes("code") ||
    lower.includes("consolas") ||
    lower.includes("jetbrains") ||
    lower.includes("fira")
  ) {
    return { regular: "Courier", bold: "Courier-Bold", italic: "Courier-Oblique" };
  }
  return { regular: "Helvetica", bold: "Helvetica-Bold", italic: "Helvetica-Oblique" };
}

function formatRange(start?: string, end?: string, isCurrent?: boolean): string {
  const s = (start || "").trim();
  const e = isCurrent ? "Present" : (end || "").trim();
  if (s && e) return `${s} – ${e}`;
  return s || e || "";
}

function isInternshipEntry(item: { employmentType?: string; jobTitle?: string }): boolean {
  const emp = String(item.employmentType || "").trim();
  if (/^intern/i.test(emp)) return true;
  if (/full[-\s]?time|part[-\s]?time|contract|freelance|permanent|regular/i.test(emp)) {
    return false;
  }
  return /intern/i.test(String(item.jobTitle || ""));
}

function getWorkItems(resume: BuilderResume) {
  return resume.experience.filter((item) => !isInternshipEntry(item));
}

function getInternshipItems(resume: BuilderResume) {
  return resume.experience.filter((item) => isInternshipEntry(item));
}

function findNamedCustomSection(resume: BuilderResume, key: string) {
  const exact = resume.customSections.find(
    (s) => s.id === key || s.title.toLowerCase() === key.toLowerCase()
  );
  if (exact) return exact;
  return null;
}

export function ResumePdfDocument({ resume }: { resume: BuilderResume }) {
  const spec = getTemplateSpec(resume.templateId);
  const fonts = resolvePdfFonts(resume.theme?.fontFamily);
  const headingFonts = resolvePdfFonts(resume.theme?.headingFont || resume.theme?.fontFamily);
  const baseFontSize = Math.max(8.5, Math.min(12.5, Number(resume.theme?.fontSize || 10)));
  const lineHeight = Math.max(1.15, Math.min(1.65, Number(resume.theme?.lineHeight || 1.35)));
  const primaryColor = resume.theme?.primaryColor || spec.defaultAccent || "#0284c7";
  const headingColor = resume.theme?.headingColor || primaryColor;
  const nameColor =
    resume.theme?.nameColor ||
    resume.theme?.headingColor ||
    (spec.layout === "single-column" ? "#0f172a" : primaryColor);
  const bodyTextColor = resume.theme?.textColor || "#1e293b";
  const pagePadding = Math.max(18, Math.min(48, Number(resume.theme?.margin || 28)));
  const sectionSpacing = Math.max(6, Math.min(20, Number(resume.theme?.sectionSpacing || 11)));
  const sidebarWidthPct = Math.max(25, Math.min(38, Number(resume.theme?.sidebarWidth || 31)));

  const hidden = new Set(resume.hiddenSections || []);
  const order = (resume.sectionOrder && resume.sectionOrder.length > 0
    ? resume.sectionOrder
    : DEFAULT_SECTION_ORDER
  ).filter((k) => !hidden.has(k));

  const sectionTitle = (key: string, fallback?: string) => {
    if (resume.sectionTitles?.[key]) return resume.sectionTitles[key];
    if (DEFAULT_SECTION_TITLES[key]) return DEFAULT_SECTION_TITLES[key];
    const custom = findNamedCustomSection(resume, key);
    return custom?.title || fallback || key;
  };

  const styles = StyleSheet.create({
    page: {
      fontFamily: fonts.regular,
      fontSize: baseFontSize,
      lineHeight,
      color: bodyTextColor,
      paddingTop: spec.layout === "accent-bar" ? 0 : pagePadding,
      paddingBottom: pagePadding,
      paddingLeft: spec.layout === "accent-bar" || spec.layout === "two-column" ? 0 : pagePadding,
      paddingRight: spec.layout === "accent-bar" || spec.layout === "two-column" ? 0 : pagePadding,
      backgroundColor: "#ffffff",
    },
    accentTopBanner: {
      height: 8,
      backgroundColor: primaryColor,
      width: "100%",
    },
    bodyWrap: {
      paddingTop: spec.layout === "accent-bar" ? pagePadding - 6 : 0,
      paddingLeft: spec.layout === "accent-bar" ? pagePadding : 0,
      paddingRight: spec.layout === "accent-bar" ? pagePadding : 0,
    },
    headerCentered: {
      alignItems: "center",
      marginBottom: sectionSpacing,
      borderBottomWidth: 1,
      borderBottomColor: "#cbd5e1",
      paddingBottom: 8,
    },
    headerLeft: {
      marginBottom: sectionSpacing,
      borderBottomWidth: spec.layout === "accent-bar" ? 2 : 1,
      borderBottomColor: spec.layout === "accent-bar" ? primaryColor : "#cbd5e1",
      paddingBottom: 8,
    },
    nameText: {
      fontFamily: headingFonts.bold,
      fontSize: baseFontSize + 9,
      color: nameColor,
      marginBottom: 2,
    },
    roleText: {
      fontFamily: headingFonts.bold,
      fontSize: baseFontSize + 1.5,
      color: "#475569",
      marginBottom: 4,
    },
    contactRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      fontSize: Math.max(8, baseFontSize - 1),
      color: "#475569",
    },
    sectionContainer: {
      marginBottom: sectionSpacing,
    },
    sectionHeader: {
      fontFamily: headingFonts.bold,
      fontSize: baseFontSize + 1.5,
      color: headingColor,
      textTransform: "uppercase",
      letterSpacing: 0.7,
      borderBottomWidth: 1,
      borderBottomColor:
        resume.theme?.headingColor
          ? headingColor
          : spec.layout === "single-column"
            ? "#cbd5e1"
            : primaryColor,
      paddingBottom: 2,
      marginBottom: 5,
    },
    itemBlock: {
      marginBottom: 6,
    },
    itemHeaderRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "baseline",
      gap: 8,
    },
    itemTitle: {
      fontFamily: headingFonts.bold,
      fontSize: baseFontSize + 0.5,
      color: "#0f172a",
    },
    itemMeta: {
      fontSize: Math.max(8, baseFontSize - 1),
      color: "#64748b",
      fontFamily: fonts.italic,
    },
    itemSub: {
      fontSize: Math.max(8.5, baseFontSize - 0.5),
      color: "#334155",
      marginBottom: 2,
    },
    bulletRow: {
      flexDirection: "row",
      marginBottom: 1.5,
      paddingLeft: 4,
    },
    bulletDot: {
      width: 10,
      fontFamily: fonts.bold,
      color: primaryColor,
    },
    bulletText: {
      flex: 1,
      color: bodyTextColor,
    },
    skillRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      marginBottom: 3,
    },
    skillLabel: {
      fontFamily: headingFonts.bold,
      color: "#0f172a",
      marginRight: 4,
      textTransform: "capitalize",
    },
    twoColRoot: {
      flexDirection: "row",
      minHeight: "100%",
    },
    sidebar: {
      width: `${sidebarWidthPct}%`,
      backgroundColor: "#f8fafc",
      borderRightWidth: 2,
      borderRightColor: primaryColor,
      padding: Math.max(16, pagePadding - 4),
    },
    mainCol: {
      width: `${100 - sidebarWidthPct}%`,
      padding: pagePadding,
    },
    link: {
      color: primaryColor,
      textDecoration: "none",
    },
  });

  const renderPersonalHeader = (inSidebar = false) => {
    if (hidden.has("personal")) return null;
    const p = resume.personal;
    const contacts = [p.email, p.phone, p.location].filter(Boolean);
    const links = [
      p.linkedin ? { label: "LinkedIn", url: p.linkedin } : null,
      p.github ? { label: "GitHub", url: p.github } : null,
      p.website ? { label: "Portfolio", url: p.website } : null,
    ].filter(Boolean) as Array<{ label: string; url: string }>;

    const useCentered = spec.id === "jakes-resume" || spec.id === "classic";

    return (
      <View style={inSidebar ? { marginBottom: sectionSpacing + 4 } : useCentered ? styles.headerCentered : styles.headerLeft}>
        <Text style={styles.nameText}>{p.fullName || resume.title || "Candidate Name"}</Text>
        {p.jobTitle ? <Text style={styles.roleText}>{p.jobTitle}</Text> : null}
        <View style={styles.contactRow}>
          {contacts.map((c, idx) => (
            <Text key={idx}>{idx > 0 ? `•  ${c}` : c}</Text>
          ))}
          {links.map((l) => (
            <Link key={l.label} src={l.url} style={styles.link}>
              {`•  ${l.label}`}
            </Link>
          ))}
        </View>
      </View>
    );
  };

  const renderSection = (key: string) => {
    if (hidden.has(key) || key === "personal") return null;

    if (key === "summary") {
      if (!resume.summary?.trim()) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("summary")}</Text>
          <Text>{resume.summary}</Text>
        </View>
      );
    }

    if (key === "experience" || key === "internships") {
      const items = key === "internships" ? getInternshipItems(resume) : getWorkItems(resume);
      if (items.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle(key)}</Text>
          {items.map((exp) => {
            const bullets =
              exp.bullets && exp.bullets.length > 0
                ? exp.bullets
                : (exp.description || "")
                    .split(/\r?\n/)
                    .map((s) => s.replace(/^[-•*]\s*/, "").trim())
                    .filter(Boolean);
            return (
              <View key={exp.id} style={styles.itemBlock} wrap={false}>
                <View style={styles.itemHeaderRow}>
                  <Text style={styles.itemTitle}>{exp.jobTitle}</Text>
                  <Text style={styles.itemMeta}>{formatRange(exp.startDate, exp.endDate, exp.isCurrent)}</Text>
                </View>
                <Text style={styles.itemSub}>
                  {[exp.company, exp.location, exp.employmentType].filter(Boolean).join(" • ")}
                </Text>
                {bullets.map((b, i) => (
                  <View key={i} style={styles.bulletRow}>
                    <Text style={styles.bulletDot}>•</Text>
                    <Text style={styles.bulletText}>{b}</Text>
                  </View>
                ))}
              </View>
            );
          })}
        </View>
      );
    }

    if (key === "education") {
      if (resume.education.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("education")}</Text>
          {resume.education.map((edu) => (
            <View key={edu.id} style={styles.itemBlock} wrap={false}>
              <View style={styles.itemHeaderRow}>
                <Text style={styles.itemTitle}>
                  {[edu.degree, edu.fieldOfStudy].filter(Boolean).join(" in ")}
                </Text>
                <Text style={styles.itemMeta}>{formatRange(edu.startDate, edu.endDate, edu.isCurrent)}</Text>
              </View>
              <Text style={styles.itemSub}>{edu.institution}</Text>
              {edu.details ? <Text>{edu.details}</Text> : null}
            </View>
          ))}
        </View>
      );
    }

    if (key === "skills") {
      const nonEmptyGroups = resume.skills.filter((g) => g.skills.length > 0);
      if (nonEmptyGroups.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("skills")}</Text>
          {nonEmptyGroups.map((grp) => (
            <View key={grp.id} style={styles.skillRow}>
              <Text style={styles.skillLabel}>{`${grp.name}:`}</Text>
              <Text>{grp.skills.join(", ")}</Text>
            </View>
          ))}
        </View>
      );
    }

    if (key === "projects") {
      if (resume.projects.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("projects")}</Text>
          {resume.projects.map((proj) => {
            const bullets =
              proj.bullets && proj.bullets.length > 0
                ? proj.bullets
                : (proj.description || "")
                    .split(/\r?\n/)
                    .map((s) => s.replace(/^[-•*]\s*/, "").trim())
                    .filter(Boolean);
            return (
              <View key={proj.id} style={styles.itemBlock} wrap={false}>
                <View style={styles.itemHeaderRow}>
                  <Text style={styles.itemTitle}>
                    {proj.title}
                    {proj.role ? ` — ${proj.role}` : ""}
                  </Text>
                  <Text style={styles.itemMeta}>{formatRange(proj.startDate, proj.endDate, proj.isOngoing)}</Text>
                </View>
                {proj.technologies.length > 0 ? (
                  <Text style={styles.itemSub}>{`Stack: ${proj.technologies.join(", ")}`}</Text>
                ) : null}
                {bullets.map((b, i) => (
                  <View key={i} style={styles.bulletRow}>
                    <Text style={styles.bulletDot}>•</Text>
                    <Text style={styles.bulletText}>{b}</Text>
                  </View>
                ))}
                {proj.link ? (
                  <Link src={proj.link} style={styles.link}>
                    {proj.link}
                  </Link>
                ) : null}
              </View>
            );
          })}
        </View>
      );
    }

    if (key === "certifications") {
      if (resume.certifications.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("certifications")}</Text>
          {resume.certifications.map((cert) => (
            <View key={cert.id} style={styles.itemBlock}>
              <View style={styles.itemHeaderRow}>
                <Text style={styles.itemTitle}>{cert.name}</Text>
                <Text style={styles.itemMeta}>{cert.date}</Text>
              </View>
              {cert.issuer ? <Text style={styles.itemSub}>{cert.issuer}</Text> : null}
            </View>
          ))}
        </View>
      );
    }

    if (key === "languages") {
      if (resume.languages.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("languages")}</Text>
          <Text>
            {resume.languages.map((l) => `${l.language}${l.proficiency ? ` (${l.proficiency})` : ""}`).join("  •  ")}
          </Text>
        </View>
      );
    }

    if (key === "achievements") {
      if (resume.achievements.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("achievements")}</Text>
          {resume.achievements.map((ach) => (
            <View key={ach.id} style={styles.itemBlock}>
              <View style={styles.itemHeaderRow}>
                <Text style={styles.itemTitle}>{ach.title}</Text>
                <Text style={styles.itemMeta}>{ach.date}</Text>
              </View>
              {ach.description ? <Text>{ach.description}</Text> : null}
            </View>
          ))}
        </View>
      );
    }

    if (key === "interests") {
      if (!resume.interests?.trim()) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("interests")}</Text>
          <Text>{resume.interests}</Text>
        </View>
      );
    }

    if (key === "references") {
      if (resume.references.length === 0) return null;
      return (
        <View key={key} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle("references")}</Text>
          {resume.references.map((ref) => (
            <View key={ref.id} style={styles.itemBlock}>
              <Text style={styles.itemTitle}>{`${ref.name}${ref.jobTitle ? ` — ${ref.jobTitle}` : ""}`}</Text>
              <Text style={styles.itemSub}>
                {[ref.company, ref.email, ref.phone].filter(Boolean).join(" • ")}
              </Text>
            </View>
          ))}
        </View>
      );
    }

    const custom = findNamedCustomSection(resume, key);
    if (custom) {
      const items = custom.items || [];
      const content = (custom.content || "").trim();
      if (items.length === 0 && !content) return null;
      return (
        <View key={custom.id} style={styles.sectionContainer}>
          <Text style={styles.sectionHeader}>{sectionTitle(key, custom.title)}</Text>
          {content ? <Text style={{ marginBottom: items.length ? 3 : 0 }}>{content}</Text> : null}
          {items.map((item, idx) => (
            <View key={idx} style={styles.bulletRow}>
              <Text style={styles.bulletDot}>•</Text>
              <Text style={styles.bulletText}>{item}</Text>
            </View>
          ))}
        </View>
      );
    }

    return null;
  };

  if (spec.layout === "two-column") {
    const sidebarKeys = new Set(["skills", "languages", "certifications", "interests", "references"]);
    const sidebarSections = order.filter((k) => sidebarKeys.has(k));
    const mainSections = order.filter((k) => k !== "personal" && !sidebarKeys.has(k));

    return (
      <Document title={resume.title || "Resume"}>
        <Page size="A4" style={styles.page}>
          <View style={styles.twoColRoot}>
            <View style={styles.sidebar}>
              {renderPersonalHeader(true)}
              {sidebarSections.map((k) => renderSection(k))}
            </View>
            <View style={styles.mainCol}>
              {mainSections.map((k) => renderSection(k))}
              {resume.customSections
                .filter((cs) => !order.includes(cs.id) && !order.includes(cs.title.toLowerCase()) && !hidden.has(cs.id))
                .map((cs) => renderSection(cs.id))}
            </View>
          </View>
        </Page>
      </Document>
    );
  }

  return (
    <Document title={resume.title || "Resume"}>
      <Page size="A4" style={styles.page}>
        {spec.layout === "accent-bar" ? <View style={styles.accentTopBanner} /> : null}
        <View style={styles.bodyWrap}>
          {renderPersonalHeader(false)}
          {order.map((k) => renderSection(k))}
          {resume.customSections
            .filter((cs) => !order.includes(cs.id) && !order.includes(cs.title.toLowerCase()) && !hidden.has(cs.id))
            .map((cs) => renderSection(cs.id))}
        </View>
      </Page>
    </Document>
  );
}
