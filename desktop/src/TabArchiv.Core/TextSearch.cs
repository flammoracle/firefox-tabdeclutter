using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace TabArchiv.Core;

/// <summary>
/// Zerlegte Sucheingabe, gleiche Syntax wie in der Erweiterung:
/// <c>wort "genaue phrase" -ausschliessen site:example.org</c>
/// </summary>
public sealed class SearchQuery
{
    public List<string> IncludeTerms { get; } = new();

    public List<string> ExcludeTerms { get; } = new();

    public List<string> Sites { get; } = new();

    public bool IsEmpty => IncludeTerms.Count == 0 && Sites.Count == 0;

    private static readonly Regex TokenPattern = new("(-?)\"([^\"]+)\"|(\\S+)", RegexOptions.Compiled);

    public static SearchQuery Parse(string queryText)
    {
        var query = new SearchQuery();

        foreach (Match match in TokenPattern.Matches(queryText ?? ""))
        {
            if (match.Groups[2].Success)
            {
                var phrase = TextNormalizer.Normalize(match.Groups[2].Value);

                if (match.Groups[1].Value == "-")
                {
                    query.ExcludeTerms.Add(phrase);
                }
                else
                {
                    query.IncludeTerms.Add(phrase);
                }

                continue;
            }

            var token = match.Groups[3].Value;

            if (token.StartsWith("site:", StringComparison.OrdinalIgnoreCase) && token.Length > 5)
            {
                query.Sites.Add(TextNormalizer.Normalize(token.Substring(5)));
            }
            else if (token.StartsWith('-') && token.Length > 1)
            {
                query.ExcludeTerms.Add(TextNormalizer.Normalize(token.Substring(1)));
            }
            else
            {
                query.IncludeTerms.Add(TextNormalizer.Normalize(token));
            }
        }

        return query;
    }
}

/// <summary>
/// Vereinheitlicht Text fuer die Suche: klein, Umlaute als ae/oe/ue/ss,
/// sonstige Akzente entfernt. Muss zur Erweiterung passen.
/// </summary>
public static class TextNormalizer
{
    public static string Normalize(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return "";
        }

        var lowerText = text.ToLowerInvariant()
            .Replace("ä", "ae")
            .Replace("ö", "oe")
            .Replace("ü", "ue")
            .Replace("ß", "ss");

        var decomposed = lowerText.Normalize(NormalizationForm.FormD);
        var builder = new StringBuilder(decomposed.Length);

        foreach (var character in decomposed)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(character) != UnicodeCategory.NonSpacingMark)
            {
                builder.Append(character);
            }
        }

        return builder.ToString().Normalize(NormalizationForm.FormC);
    }

    /// <summary>
    /// Ausschnitt um den ersten Treffer, wie in der Erweiterung.
    /// </summary>
    public static string BuildSnippet(string originalText, IEnumerable<string> normalizedTerms, int radius = 90)
    {
        if (string.IsNullOrEmpty(originalText))
        {
            return "";
        }

        var normalizedText = Normalize(originalText);

        foreach (var term in normalizedTerms)
        {
            var position = normalizedText.IndexOf(term, StringComparison.Ordinal);

            if (position < 0)
            {
                continue;
            }

            var ratio = (double)originalText.Length / Math.Max(normalizedText.Length, 1);
            var approximatePosition = (int)(position * ratio);
            var start = Math.Max(0, approximatePosition - radius);
            var end = Math.Min(originalText.Length, approximatePosition + term.Length + radius);

            return (start > 0 ? "… " : "") + originalText.Substring(start, end - start) + (end < originalText.Length ? " …" : "");
        }

        return "";
    }

    public static string HostOf(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri))
        {
            return uri.Host;
        }

        return "";
    }
}
