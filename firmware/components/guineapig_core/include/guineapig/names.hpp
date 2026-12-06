// Převod výčtů na názvy z protokolu a zpět (stejné řetězce jako v JSON a v TypeScriptu).
#pragma once

#include <array>
#include <cstddef>
#include <string_view>

namespace guineapig::detail {

template <typename Enum, std::size_t N>
constexpr std::string_view enumName(const std::array<std::string_view, N>& names, Enum value) {
  const auto index = static_cast<std::size_t>(value);
  return index < N ? names[index] : std::string_view{};
}

template <typename Enum, std::size_t N>
constexpr bool parseEnumName(const std::array<std::string_view, N>& names, std::string_view text,
                             Enum& out) {
  for (std::size_t i = 0; i < N; ++i) {
    if (names[i] == text) {
      out = static_cast<Enum>(i);
      return true;
    }
  }
  return false;
}

}  // namespace guineapig::detail
